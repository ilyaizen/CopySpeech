package com.copyspeech.tts;

import android.app.PendingIntent;
import android.content.Intent;
import android.net.Uri;
import android.os.Bundle;
import android.os.Binder;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;
import android.util.Log;

import androidx.annotation.Nullable;
import androidx.media3.common.AudioAttributes;
import androidx.media3.common.C;
import androidx.media3.common.ForwardingPlayer;
import androidx.media3.common.MediaItem;
import androidx.media3.common.MediaMetadata;
import androidx.media3.common.PlaybackException;
import androidx.media3.common.Player;
import androidx.media3.common.util.UnstableApi;
import androidx.media3.exoplayer.ExoPlayer;
import androidx.media3.session.CommandButton;
import androidx.media3.session.MediaSession;
import androidx.media3.session.MediaSessionService;
import androidx.media3.session.SessionCommand;
import androidx.media3.session.SessionCommands;
import androidx.media3.session.SessionResult;

import com.google.common.collect.ImmutableList;
import com.google.common.util.concurrent.Futures;
import com.google.common.util.concurrent.ListenableFuture;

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


    public static final String ACTION_BIND = "com.copyspeech.tts.action.BIND_LOCAL";

    private static final String CHUNK_PREFIX = "speech-";
    /** How often the playing sentence's position is reported while a reading is active. */
    private static final long PROGRESS_INTERVAL_MS = 120L;
    private static final float SPEED_MIN = 0.5f;
    private static final float SPEED_MAX = 2.0f;
    /** Custom session command for the Stop button on the system media card (Android 13+ builds the card from the session). */
    static final String STOP_COMMAND_ACTION = "com.copyspeech.tts.command.STOP";
    /** Built in onCreate, not here: an Android object in a static initializer breaks the JVM unit tests. */
    private SessionCommand stopCommand;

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

    // Everything below is touched on the main thread only, except the writer
    // thread, which only writes files and posts back to mainHandler.
    /** Files of the items in the player's queue, in queue order. */
    private final List<File> chunkFiles = new ArrayList<>();
    /** Chunk writes not yet in the queue, per reading. */
    private final PlaybackRules.PendingWrites pendingWrites = new PlaybackRules.PendingWrites();

    private ExoPlayer player;
    private MediaSession mediaSession;

    private long activeReadingId = -1;
    private boolean synthesisFinished = false;
    private boolean userPaused = false;
    private boolean finalizing = false;
    /** True while the queue is being edited, so the state callbacks that causes do not end the reading. */
    private boolean queueUpdating = false;
    private float speed = 1.0f;

    /**
     * Samples the player every PROGRESS_INTERVAL_MS while it is playing. It stops itself when playback pauses
     * (the emit on pause holds the highlight) and restarts on play; finalizeReading and onDestroy stop it too.
     */
    private final Runnable progressTick = new Runnable() {
        @Override
        public void run() {
            if (activeReadingId < 0 || player == null) return;
            emitProgress();
            if (player.isPlaying()) mainHandler.postDelayed(this, PROGRESS_INTERVAL_MS);
        }
    };

    /** The running service, so the hold notification can stop the reading in-process. */
    @Nullable
    private static volatile PlaybackService current;

    /** Stop from a notification (ours, or the hold's): calls stop() on the running service. False when none is running. */
    static boolean stopFromNotification() {
        PlaybackService service = current;
        if (service == null) return false;
        service.stop();
        return true;
    }

    @Override
    public void onCreate() {
        super.onCreate();
        current = this;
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
                    emitProgress();
                    startProgressTicker();
                    return;
                }
                int state = player.getPlaybackState();
                if (state == Player.STATE_IDLE || state == Player.STATE_BUFFERING) return;
                if (state == Player.STATE_ENDED) {
                    maybeFinish();
                    return;
                }
                emit("paused", readingId, null);
                emitProgress();
            }

            @Override
            public void onPlaybackStateChanged(int playbackState) {
                if (playbackState == Player.STATE_ENDED) maybeFinish();
            }

            @Override
            public void onPlayWhenReadyChanged(boolean playWhenReady, int reason) {
                // A pause the user must undo (their own request from the app, notification, lock screen or
                // Bluetooth; headphones unplugged; permanent focus loss) keeps the next sentence silent. A
                // resume from those sources clears it. Other reasons, such as END_OF_MEDIA_ITEM, leave it alone.
                // Transient focus loss keeps playWhenReady true and ExoPlayer resumes by itself.
                if (!playWhenReady && PlaybackRules.isUserPause(reason)) {
                    userPaused = true;
                } else if (playWhenReady && (reason == Player.PLAY_WHEN_READY_CHANGE_REASON_USER_REQUEST
                        || reason == Player.PLAY_WHEN_READY_CHANGE_REASON_REMOTE)) {
                    userPaused = false;
                }
            }

            @Override
            public void onMediaItemTransition(@Nullable MediaItem mediaItem, int reason) {
                // An automatic transition means the head item has finished playing.
                if (reason == Player.MEDIA_ITEM_TRANSITION_REASON_AUTO) removeHeadItem();
                emitProgress();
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

        // Media key, Bluetooth and lock-screen stop call this player's stop(). Routing it here means every external
        // stop finalizes the reading and emits idle to the UI. Our own queue edits use the wrapped player directly.
        ForwardingPlayer sessionPlayer = new ForwardingPlayer(player) {
            @Override
            public void stop() {
                PlaybackService.this.stop();
            }
        };
        // The system media card shows only session buttons on Android 13+, so Stop is a session button.
        stopCommand = new SessionCommand(STOP_COMMAND_ACTION, Bundle.EMPTY);
        CommandButton stopButton = new CommandButton.Builder(CommandButton.ICON_STOP)
                .setDisplayName("Stop")
                .setSessionCommand(stopCommand)
                .build();
        mediaSession = new MediaSession.Builder(this, sessionPlayer)
                .setId("copyspeech")
                .setSessionActivity(openAppIntent())
                .setMediaButtonPreferences(ImmutableList.of(stopButton))
                .setCallback(new MediaSession.Callback() {
                    @Override
                    public MediaSession.ConnectionResult onConnect(MediaSession session, MediaSession.ControllerInfo controller) {
                        // Our own app and trusted system controllers (lock screen, Bluetooth, car) only.
                        if (controller.getPackageName().equals(getPackageName()) || controller.isTrusted()) {
                            SessionCommands commands = MediaSession.ConnectionResult.DEFAULT_SESSION_COMMANDS
                                    .buildUpon()
                                    .add(stopCommand)
                                    .build();
                            return MediaSession.ConnectionResult.accept(
                                    commands, MediaSession.ConnectionResult.DEFAULT_PLAYER_COMMANDS);
                        }
                        return MediaSession.ConnectionResult.reject();
                    }

                    @Override
                    public ListenableFuture<SessionResult> onCustomCommand(MediaSession session,
                            MediaSession.ControllerInfo controller, SessionCommand customCommand, Bundle args) {
                        if (STOP_COMMAND_ACTION.equals(customCommand.customAction)) {
                            Log.i(TAG, "Stop from the media card");
                            PlaybackService.this.stop();
                        }
                        return Futures.immediateFuture(new SessionResult(SessionResult.RESULT_SUCCESS));
                    }
                })
                .build();
        // The service only posts the media notification and runs in the foreground for sessions added here.
        addSession(mediaSession);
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
        // The service is exported for the media session (system UI, Bluetooth, headsets). Our notification actions
        // go through PlaybackControlReceiver, so no custom start action is handled here.
        return super.onStartCommand(intent, flags, startId);
    }

    @Override
    public void onTaskRemoved(@Nullable Intent rootIntent) {
        // The WebView is gone once the task is swiped away.
        onWebViewGone();
        super.onTaskRemoved(rootIntent);
    }

    @Override
    public void onDestroy() {
        if (current == this) current = null;
        readingActive = false;
        stopProgressTicker();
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

    /**
     * Starts a reading and replaces any reading in progress. Called while the app is in front,
     * before any sentence is ready, so the foreground service starts from the visible activity.
     */
    public void begin(long readingId) {
        queueUpdating = true;
        try {
            player.stop();
            player.clearMediaItems();
        } finally {
            queueUpdating = false;
        }
        deleteChunkFiles();
        activeReadingId = readingId;
        synthesisFinished = false;
        userPaused = false;
        finalizing = false;
        readingActive = true;
        startProgressTicker();
    }

    /** Queues one sentence. Chunks for a reading that is no longer active are dropped. */
    public void enqueue(long readingId, long seq, byte[] pcm16, int sampleRate) {
        if (readingId != activeReadingId || finalizing) return;
        pendingWrites.add(readingId);
        writer.execute(() -> writeChunk(readingId, seq, pcm16, sampleRate));
    }

    public void finishReading(long readingId) {
        if (readingId != activeReadingId) return;
        synthesisFinished = true;
        SynthesisHoldService.release(readingId);
        maybeFinish();
    }

    /**
     * The WebView that synthesizes the reading is gone (activity destroyed or task removed).
     * Nothing more will arrive: let the queued sentences play out, then finish.
     */
    public void onWebViewGone() {
        if (activeReadingId < 0) return;
        synthesisFinished = true;
        SynthesisHoldService.release(activeReadingId);
        if (!userPaused && player.getMediaItemCount() > 0) player.play();
        maybeFinish();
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

    private void writeChunk(long readingId, long seq, byte[] pcm16, int sampleRate) {
        try {
            File file = new File(getCacheDir(), String.format(Locale.US, "%s%d-%d.wav", CHUNK_PREFIX, readingId, System.nanoTime()));
            try (FileOutputStream out = new FileOutputStream(file)) {
                out.write(wavHeader(pcm16.length, sampleRate));
                out.write(pcm16);
            }
            mainHandler.post(() -> onChunkReady(readingId, seq, file));
        } catch (IOException error) {
            Log.e(TAG, "Could not write speech chunk", error);
            mainHandler.post(() -> {
                pendingWrites.settle(readingId);
                emitError(readingId, "Could not queue audio.");
            });
        }
    }

    private void onChunkReady(long readingId, long seq, File file) {
        pendingWrites.settle(readingId);
        if (readingId != activeReadingId || finalizing) {
            //noinspection ResultOfMethodCallIgnored
            file.delete();
            return;
        }
        queueUpdating = true;
        try {
            boolean ended = player.getPlaybackState() == Player.STATE_ENDED;
            if (ended) {
                // Every queued sentence has played. The last one was never removed, because no
                // later item auto-advanced into it.
                while (!chunkFiles.isEmpty()) removeHeadItem();
            }
            chunkFiles.add(file);
            player.addMediaItem(buildItem(file, seq));
            if (ended) {
                // Do not rely on ExoPlayer restarting an ENDED playlist on append: seek explicitly.
                player.seekTo(player.getMediaItemCount() - 1, 0);
            }
            if (player.getPlaybackState() == Player.STATE_IDLE) player.prepare();
            player.setPlaybackSpeed(speed);
            if (!userPaused) player.play();
        } finally {
            queueUpdating = false;
        }
    }

    /** Removes the item that just finished (always at index 0) and deletes its chunk file. */
    private void removeHeadItem() {
        if (chunkFiles.isEmpty()) return;
        File finished = chunkFiles.remove(0);
        if (player.getMediaItemCount() > 0) player.removeMediaItem(0);
        //noinspection ResultOfMethodCallIgnored
        finished.delete();
        emitProgress();
    }

    /** The media item carries its sentence's sequence number, so progress can name the sentence playing. */
    private MediaItem buildItem(File file, long seq) {
        // The artist is shown on the lock screen and in the notification, so it never carries the selected text.
        return new MediaItem.Builder()
                .setMediaId(PlaybackRules.mediaIdForSeq(seq))
                .setUri(Uri.fromFile(file))
                .setMediaMetadata(new MediaMetadata.Builder()
                        .setTitle("CopySpeech")
                        .setArtist("Reading aloud")
                        .build())
                .build();
    }

    /** Finishes the reading once synthesis is done and the queue has played out. */
    private void maybeFinish() {
        if (queueUpdating || activeReadingId < 0 || finalizing) return;
        boolean ended = player.getPlaybackState() == Player.STATE_ENDED;
        if (PlaybackRules.shouldFinalize(synthesisFinished, pendingWrites.count(activeReadingId),
                ended, player.getMediaItemCount())) {
            finalizeReading();
        }
    }

    private void finalizeReading() {
        if (finalizing) return;
        finalizing = true;
        long finishedId = activeReadingId;
        activeReadingId = -1;
        synthesisFinished = false;
        userPaused = false;
        readingActive = false;
        SynthesisHoldService.release(finishedId);
        stopProgressTicker();
        if (player != null) {
            player.stop();
            player.clearMediaItems();
        }
        deleteChunkFiles();
        emit("idle", finishedId, null);
        finalizing = false;
        pauseAllPlayersAndStopSelf();
    }

    /** Play/pause from the notification, called in-process by PlaybackControlReceiver. No-op when not running. */
    static void togglePlaybackFromNotification() {
        PlaybackService service = current;
        if (service == null || service.player == null) return;
        if (service.player.isPlaying()) {
            service.pause();
        } else {
            service.resume();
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

    /**
     * Reports the playing sentence: its seq (-1 when the player holds none), its content position and duration
     * in ms, and whether it plays. Position is ExoPlayer's content time, so it does not depend on speed.
     */
    private void emitProgress() {
        if (player == null || activeReadingId < 0) return;
        MediaItem item = player.getCurrentMediaItem();
        long seq = item == null ? -1L : PlaybackRules.seqFromMediaId(item.mediaId);
        long positionMs = Math.max(0L, player.getCurrentPosition());
        long durationMs = PlaybackRules.knownDurationMs(player.getDuration());
        PlaybackEvents.INSTANCE.emitProgress(activeReadingId, seq, positionMs, durationMs, player.isPlaying());
    }

    private void startProgressTicker() {
        mainHandler.removeCallbacks(progressTick);
        mainHandler.post(progressTick);
    }

    private void stopProgressTicker() {
        mainHandler.removeCallbacks(progressTick);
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
