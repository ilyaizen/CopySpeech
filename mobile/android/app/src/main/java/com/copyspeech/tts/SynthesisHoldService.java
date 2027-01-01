package com.copyspeech.tts;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.os.Build;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;
import android.os.PowerManager;
import android.os.SystemClock;
import android.util.Log;

import androidx.annotation.Nullable;
import androidx.core.app.NotificationCompat;

/**
 * Keeps the process foreground and awake while the WebView synthesizes a reading. Synthesis is not media
 * playback, so Media3 drops its foreground state before the first sentence, between sentences and while
 * paused. This service is the only thing that holds the process during that time. It has its own quiet
 * notification with a Stop action, and it stops once the reading is finished, stopped, failed, or released.
 *
 * Started with startForegroundService from ProcessTextActivity (while it is in front) and from the Play
 * path. A refused start never breaks the reading: the reading still runs, only the background guarantee is lost.
 */
public class SynthesisHoldService extends Service {

    private static final String TAG = "CopySpeechHold";

    static final String ACTION_HOLD = "com.copyspeech.tts.action.HOLD";
    static final String ACTION_CLAIM = "com.copyspeech.tts.action.CLAIM";
    static final String ACTION_STOP = "com.copyspeech.tts.action.HOLD_STOP";
    static final String EXTRA_READING_ID = "com.copyspeech.tts.extra.HOLD_READING_ID";

    static final String CHANNEL_ID = "copyspeech_hold";
    static final String CHANNEL_NAME = "Preparing speech";
    static final int NOTIFICATION_ID = 1002;
    /** A hold that no begin() claims is released after this long. */
    static final long UNCLAIMED_TIMEOUT_MS = 90L * 1000L;
    /** Safety bound on the wake lock: it is released on every exit path and also expires on its own. */
    static final long WAKE_LOCK_TIMEOUT_MS = 30L * 60L * 1000L;

    private static final PlaybackRules.HoldLedger LEDGER = new PlaybackRules.HoldLedger();
    private static final Handler MAIN = new Handler(Looper.getMainLooper());
    @Nullable
    private static SynthesisHoldService running;

    private static final Runnable UNCLAIMED_TIMEOUT = () -> {
        boolean drop;
        synchronized (SynthesisHoldService.class) {
            drop = LEDGER.timeoutUnclaimed();
        }
        if (drop) stopRunning();
    };

    private PowerManager.WakeLock wakeLock;

    // ---- static API (any thread) ----

    /** A selection was accepted while the process is in front: hold until a reading claims it or the timeout. */
    static void hold(Context context) {
        synchronized (SynthesisHoldService.class) {
            LEDGER.hold();
            scheduleUnclaimedTimeout();
        }
        send(context, ACTION_HOLD, -1);
    }

    /** The WebView has begun reading this reading: the hold now belongs to it. */
    static void claim(Context context, long readingId) {
        synchronized (SynthesisHoldService.class) {
            LEDGER.claim(readingId);
            MAIN.removeCallbacks(UNCLAIMED_TIMEOUT);
        }
        send(context, ACTION_CLAIM, readingId);
    }

    /** True once for a begin that arrives after the user stopped the selection before it began (within the window). */
    static synchronized boolean consumeRefusedBegin() {
        return LEDGER.consumeRefusedBegin(SystemClock.elapsedRealtime());
    }

    /** The WebView found no pending selection, so a refusal for one that was discarded can never be needed. */
    static synchronized void clearRefusal() {
        LEDGER.clearRefusal();
    }

    /** Synthesis of this reading is over. A release for any other reading is ignored. */
    static void release(long readingId) {
        boolean drop;
        synchronized (SynthesisHoldService.class) {
            drop = LEDGER.release(readingId);
            if (drop) MAIN.removeCallbacks(UNCLAIMED_TIMEOUT);
        }
        if (drop) stopRunning();
    }

    /** Stop, gated or empty text, error, WebView gone: drop whatever is held. */
    static void releaseAll() {
        boolean drop;
        synchronized (SynthesisHoldService.class) {
            drop = LEDGER.releaseAll();
            MAIN.removeCallbacks(UNCLAIMED_TIMEOUT);
        }
        if (drop) stopRunning();
    }

    private static void scheduleUnclaimedTimeout() {
        MAIN.removeCallbacks(UNCLAIMED_TIMEOUT);
        if (LEDGER.isUnclaimed()) MAIN.postDelayed(UNCLAIMED_TIMEOUT, UNCLAIMED_TIMEOUT_MS);
    }

    private static void stopRunning() {
        MAIN.post(() -> {
            // Re-check under the lock: a new selection may have taken the hold since this stop was posted.
            synchronized (SynthesisHoldService.class) {
                if (LEDGER.isHeld()) return;
            }
            SynthesisHoldService service = running;
            if (service != null) service.stopHold();
        });
    }

    private static void send(Context context, String action, long readingId) {
        try {
            Intent intent = new Intent(context, SynthesisHoldService.class).setAction(action);
            if (readingId >= 0) intent.putExtra(EXTRA_READING_ID, readingId);
            context.startForegroundService(intent);
        } catch (RuntimeException error) {
            Log.e(TAG, "Could not start the synthesis hold; the reading continues without it", error);
        }
    }

    // ---- service lifecycle (main thread) ----

    @Override
    public void onCreate() {
        super.onCreate();
        running = this;
    }

    @Override
    public int onStartCommand(@Nullable Intent intent, int flags, int startId) {
        String action = intent != null ? intent.getAction() : null;
        if (ACTION_STOP.equals(action)) {
            stopReadingFromNotification();
            return START_NOT_STICKY;
        }
        // Must be foreground within five seconds of startForegroundService, so this comes first.
        if (!enterForeground()) {
            stopHold();
            return START_NOT_STICKY;
        }
        boolean held;
        synchronized (SynthesisHoldService.class) {
            held = LEDGER.isHeld();
        }
        if (!held) {
            stopHold();
            return START_NOT_STICKY;
        }
        acquireWakeLock();
        return START_NOT_STICKY;
    }

    @Nullable
    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }

    @Override
    public void onDestroy() {
        if (running == this) running = null;
        releaseWakeLock();
        super.onDestroy();
    }

    /**
     * The hold's own Stop, in every state. Calls into the running PlaybackService directly (no service intent), drops
     * a selection the WebView has not begun yet, and emits idle so the UI returns to the launcher.
     */
    private void stopReadingFromNotification() {
        long previous;
        synchronized (SynthesisHoldService.class) {
            previous = LEDGER.cancel(SystemClock.elapsedRealtime());
            MAIN.removeCallbacks(UNCLAIMED_TIMEOUT);
        }
        Log.i(TAG, "Stop on hold notification: owner=" + previous + " (-1 = not begun yet, -2 = no hold)");
        CopySpeechPlaybackPlugin.discardPendingText();
        boolean playerStopped = PlaybackService.stopFromNotification();
        Log.i(TAG, "PlaybackService stopped in-process: " + playerStopped);
        if (previous >= 0) PlaybackEvents.INSTANCE.emit("idle", previous, null);
        stopHold();
    }

    private boolean enterForeground() {
        try {
            ensureChannel();
            Notification notification = buildNotification();
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                startForeground(NOTIFICATION_ID, notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK);
            } else {
                startForeground(NOTIFICATION_ID, notification);
            }
            return true;
        } catch (RuntimeException error) {
            Log.e(TAG, "Could not enter the foreground for the synthesis hold", error);
            return false;
        }
    }

    private void stopHold() {
        releaseWakeLock();
        stopForeground(true);
        stopSelf();
    }

    private Notification buildNotification() {
        PendingIntent stop = PendingIntent.getService(this, 3,
                new Intent(this, SynthesisHoldService.class).setAction(ACTION_STOP),
                PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
        return new NotificationCompat.Builder(this, CHANNEL_ID)
                .setSmallIcon(R.drawable.ic_stat_copyspeech)
                .setContentTitle("CopySpeech")
                .setContentText("Preparing speech")
                .setPriority(NotificationCompat.PRIORITY_LOW)
                .setCategory(NotificationCompat.CATEGORY_SERVICE)
                .setVisibility(NotificationCompat.VISIBILITY_PRIVATE)
                .setOngoing(true)
                .setOnlyAlertOnce(true)
                .setShowWhen(false)
                .addAction(R.drawable.ic_stop, "Stop", stop)
                .build();
    }

    private void ensureChannel() {
        NotificationManager manager = getSystemService(NotificationManager.class);
        if (manager == null || manager.getNotificationChannel(CHANNEL_ID) != null) return;
        NotificationChannel channel = new NotificationChannel(CHANNEL_ID, CHANNEL_NAME, NotificationManager.IMPORTANCE_LOW);
        channel.setDescription("Shown while CopySpeech prepares speech");
        channel.setShowBadge(false);
        manager.createNotificationChannel(channel);
    }

    private void acquireWakeLock() {
        if (wakeLock == null) {
            PowerManager power = (PowerManager) getSystemService(POWER_SERVICE);
            if (power == null) return;
            wakeLock = power.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "copyspeech:synthesis");
            wakeLock.setReferenceCounted(false);
        }
        if (!wakeLock.isHeld()) wakeLock.acquire(WAKE_LOCK_TIMEOUT_MS);
    }

    private void releaseWakeLock() {
        if (wakeLock != null && wakeLock.isHeld()) wakeLock.release();
    }
}
