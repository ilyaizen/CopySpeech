package com.copyspeech.tts;

import android.app.PendingIntent;
import android.content.Intent;
import android.net.Uri;
import android.os.Binder;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;
import android.util.Log;

import androidx.annotation.Nullable;
import androidx.media3.common.AudioAttributes;
import androidx.media3.common.C;
import androidx.media3.common.MediaItem;
import androidx.media3.common.MediaMetadata;
import androidx.media3.common.PlaybackException;
import androidx.media3.common.Player;
import androidx.media3.common.util.UnstableApi;
import androidx.media3.exoplayer.ExoPlayer;
import androidx.media3.session.MediaSession;
import androidx.media3.session.MediaSessionService;

import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.nio.ByteBuffer;
import java.nio.ByteOrder;
import java.util.ArrayList;
import java.util.List;
import java.util.Locale;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/**
 * Foreground media playback for CopySpeech readings: ExoPlayer plays WAV chunks
 * written from the WebView's PCM16 as synthesis produces them. One reading runs
 * at a time; a new reading, Stop, or the end of the queue clears the queue,
 * deletes the chunk files, and removes the notification.
 */
@UnstableApi
public class PlaybackService extends MediaSessionService {

    private static final String TAG = "CopySpeechPlayback";

    public static final String ACTION_TOGGLE = "com.copyspeech.tts.action.TOGGLE";
    public static final String ACTION_STOP = "com.copyspeech.tts.action.STOP";
    public static final String ACTION_BIND = "com.copyspeech.tts.action.BIND_LOCAL";

    private static final String CHUNK_PREFIX = "speech-";
    private static final float SPEED_MIN = 0.5f;
    private static final float SPEED_MAX = 2.0f;

    private static volatile boolean readingActive = false;

    /** True while a reading is being synthesized or played (used by MainActivity's Back handling). */
    static boolean isReadingActive() {
        return readingActive;
    }

    public final class LocalBinder extends Binder {
        PlaybackService getService() {
            return PlaybackService.this;
        }
    }

    private final LocalBinder binder = new LocalBinder();
    private final Handler mainHandler = new Handler(Looper.getMainLooper());
    private final ExecutorService writer = Executors.newSingleThreadExecutor();
    private final List<File> chunkFiles = new ArrayList<>();

    private ExoPlayer player;
    private MediaSession mediaSession;

    private long activeReadingId = -1;
    private boolean synthesisFinished = false;
    private boolean userPaused = false;
    private boolean finalizing = false;
    private float speed = 1.0f;
    /** Chunks handed to the writer that have not reached the player yet (main thread). */
    private int pendingWrites = 0;

    @Override
    public void onCreate() {
        super.onCreate();
        setShowNotificationForIdlePlayer(SHOW_NOTIFICATION_FOR_IDLE_PLAYER_NEVER);

        AudioAttributes attributes = new AudioAttributes.Builder()
                .setUsage(C.USAGE_MEDIA)
                .setContentType(C.AUDIO_CONTENT_TYPE_SPEECH)
                .build();
        player = new ExoPlayer.Builder(this)
                .setAudioAttributes(attributes, /* handleAudioFocus= */ true)
                .setHandleAudioBecomingNoisy(true)
                .setWakeMode(C.WAKE_MODE_LOCAL)
                .build();
        player.addListener(new Player.Listener() {
            @Override
            public void onIsPlayingChanged(boolean isPlaying) {
                long readingId = activeReadingId;
                if (readingId < 0) return;
                if (isPlaying) {
                    emit("playing", readingId, null);
                    return;
                }
                int state = player.getPlaybackState();
                if (state == Player.STATE_IDLE || state == Player.STATE_BUFFERING) return;
                if (state == Player.STATE_ENDED) {
                    if (synthesisFinished && pendingWrites == 0) finalizeReading();
                    return;
                }
                emit("paused", readingId, null);
            }

            @Override
            public void onPlaybackStateChanged(int playbackState) {
                if (playbackState == Player.STATE_ENDED && synthesisFinished && pendingWrites == 0 && activeReadingId >= 0) {
                    finalizeReading();
                }
            }

            @Override
            public void onPlayerError(PlaybackException error) {
                long readingId = activeReadingId;
                if (readingId < 0) return;
                Log.e(TAG, "Playback failed", error);
                emit("error", readingId, "Playback failed.");
                finalizeReading();
            }
        });

        mediaSession = new MediaSession.Builder(this, player)
                .setId("copyspeech")
                .setSessionActivity(openAppIntent())
                .build();
        setMediaNotificationProvider(new PlaybackNotificationProvider(this));
    }

    private PendingIntent openAppIntent() {
        Intent intent = new Intent(this, MainActivity.class).addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP);
        return PendingIntent.getActivity(this, 0, intent, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
    }

    @Override
    public MediaSession onGetSession(MediaSession.ControllerInfo controllerInfo) {
        return mediaSession;
    }

    @Override
    public IBinder onBind(@Nullable Intent intent) {
        IBinder base = super.onBind(intent);
        if (intent != null && ACTION_BIND.equals(intent.getAction())) {
            return binder;
        }
        return base;
    }

    @Override
    public int onStartCommand(@Nullable Intent intent, int flags, int startId) {
        String action = intent != null ? intent.getAction() : null;
        if (ACTION_STOP.equals(action)) {
            stopFromNotification();
            return START_NOT_STICKY;
        }
        if (ACTION_TOGGLE.equals(action)) {
            toggleFromNotification();
            return START_STICKY;
        }
        return super.onStartCommand(intent, flags, startId);
    }

    @Override
    public void onTaskRemoved(@Nullable Intent rootIntent) {
        // The WebView is gone once the task is swiped away, so no more chunks
        // will arrive: let the already queued sentences play out and finish.
        if (activeReadingId >= 0) {
            synthesisFinished = true;
            if (player.getPlaybackState() == Player.STATE_ENDED && pendingWrites == 0) {
                finalizeReading();
            }
        }
        super.onTaskRemoved(rootIntent);
    }

    @Override
    public void onDestroy() {
        readingActive = false;
        deleteChunkFiles();
        if (mediaSession != null) {
            mediaSession.release();
            mediaSession = null;
        }
        if (player != null) {
            player.release();
            player = null;
        }
        writer.shutdownNow();
        super.onDestroy();
    }

    // ---- called from CopySpeechPlaybackPlugin on the main thread ----

    public void setSpeed(float value) {
        float clamped = Math.max(SPEED_MIN, Math.min(SPEED_MAX, value));
        if (Float.isNaN(clamped)) clamped = 1.0f;
        speed = clamped;
        if (player != null) player.setPlaybackSpeed(speed);
    }

    public void enqueue(long readingId, byte[] pcm16, int sampleRate, String text) {
        if (readingId != activeReadingId) {
            beginReading(readingId);
        }
        pendingWrites++;
        writer.execute(() -> writeChunk(readingId, pcm16, sampleRate, text));
    }

    public void finishReading(long readingId) {
        if (readingId != activeReadingId) return;
        synthesisFinished = true;
        if (player.getPlaybackState() == Player.STATE_ENDED && pendingWrites == 0) {
            finalizeReading();
        }
    }

    public void pause() {
        userPaused = true;
        if (player != null) player.pause();
    }

    public void resume() {
        userPaused = false;
        if (player == null) return;
        if (player.getPlaybackState() == Player.STATE_IDLE) player.prepare();
        player.play();
    }

    public void stop() {
        if (activeReadingId < 0 && player.getMediaItemCount() == 0) {
            pauseAllPlayersAndStopSelf();
            return;
        }
        finalizeReading();
    }

    // ---- internals (main thread unless noted) ----

    private void beginReading(long readingId) {
        activeReadingId = readingId;
        synthesisFinished = false;
        userPaused = false;
        finalizing = false;
        readingActive = true;
        player.stop();
        player.clearMediaItems();
        deleteChunkFiles();
    }

    private void writeChunk(long readingId, byte[] pcm16, int sampleRate, String text) {
        try {
            File file = new File(getCacheDir(), String.format(Locale.US, "%s%d-%d.wav", CHUNK_PREFIX, readingId, System.nanoTime()));
            try (FileOutputStream out = new FileOutputStream(file)) {
                out.write(wavHeader(pcm16.length, sampleRate));
                out.write(pcm16);
            }
            mainHandler.post(() -> onChunkReady(readingId, file, text));
        } catch (IOException error) {
            Log.e(TAG, "Could not write speech chunk", error);
            mainHandler.post(() -> {
                pendingWrites = Math.max(0, pendingWrites - 1);
                emitError(readingId, "Could not queue audio.");
            });
        }
    }

    private void onChunkReady(long readingId, File file, String text) {
        pendingWrites = Math.max(0, pendingWrites - 1);
        if (readingId != activeReadingId || finalizing) {
            //noinspection ResultOfMethodCallIgnored
            file.delete();
            return;
        }
        chunkFiles.add(file);
        MediaItem item = new MediaItem.Builder()
                .setUri(Uri.fromFile(file))
                .setMediaMetadata(new MediaMetadata.Builder()
                        .setTitle("CopySpeech")
                        .setArtist(text == null || text.isEmpty() ? "Reading aloud" : text)
                        .build())
                .build();
        player.addMediaItem(item);
        if (player.getPlaybackState() == Player.STATE_IDLE || player.getPlaybackState() == Player.STATE_ENDED) {
            player.prepare();
        }
        player.setPlaybackSpeed(speed);
        if (!userPaused) player.play();
    }

    private void finalizeReading() {
        if (finalizing) return;
        finalizing = true;
        long finishedId = activeReadingId;
        activeReadingId = -1;
        synthesisFinished = false;
        userPaused = false;
        readingActive = false;
        if (player != null) {
            player.stop();
            player.clearMediaItems();
        }
        deleteChunkFiles();
        emit("idle", finishedId, null);
        finalizing = false;
        pauseAllPlayersAndStopSelf();
    }

    private void stopFromNotification() {
        stop();
    }

    private void toggleFromNotification() {
        if (player == null) return;
        if (player.isPlaying()) {
            pause();
        } else {
            resume();
        }
    }

    private void emitError(long readingId, String message) {
        if (readingId != activeReadingId) return;
        emit("error", readingId, message);
        finalizeReading();
    }

    private void emit(String state, long readingId, String message) {
        PlaybackEvents.INSTANCE.emit(state, readingId, message);
    }

    private void deleteChunkFiles() {
        for (File file : chunkFiles) {
            //noinspection ResultOfMethodCallIgnored
            file.delete();
        }
        chunkFiles.clear();
        File[] leftovers = getCacheDir().listFiles((dir, name) -> name.startsWith(CHUNK_PREFIX));
        if (leftovers != null) {
            for (File file : leftovers) {
                //noinspection ResultOfMethodCallIgnored
                file.delete();
            }
        }
    }

    /** 16-bit mono PCM WAV header for little-endian ExoPlayer playback. */
    static byte[] wavHeader(int dataLength, int sampleRate) {
        ByteBuffer header = ByteBuffer.allocate(44).order(ByteOrder.LITTLE_ENDIAN);
        header.put("RIFF".getBytes());
        header.putInt(36 + dataLength);
        header.put("WAVE".getBytes());
        header.put("fmt ".getBytes());
        header.putInt(16);
        header.putShort((short) 1); // PCM
        header.putShort((short) 1); // mono
        header.putInt(sampleRate);
        header.putInt(sampleRate * 2);
        header.putShort((short) 2);
        header.putShort((short) 16);
        header.put("data".getBytes());
        header.putInt(dataLength);
        return header.array();
    }
}
