package com.copyspeech.tts;

import android.Manifest;
import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.content.ServiceConnection;
import android.content.SharedPreferences;
import android.os.Build;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;
import android.provider.Settings;
import android.util.Base64;
import android.util.Log;

import androidx.annotation.Nullable;

import com.getcapacitor.JSObject;
import com.getcapacitor.PermissionState;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;

import org.json.JSONObject;

import java.util.ArrayDeque;
import java.util.Queue;

/**
 * Capacitor bridge between the WebView and the native playback service:
 * queues synthesized PCM16 chunks into Media3, reports playback state, and
 * delivers text from the "CopySpeech" selection action (ACTION_PROCESS_TEXT).
 */
@CapacitorPlugin(
        name = "CopySpeechPlayback",
        permissions = {
                @Permission(alias = "notifications", strings = { Manifest.permission.POST_NOTIFICATIONS })
        })
public class CopySpeechPlaybackPlugin extends Plugin implements PlaybackEvents.Sink {

    private static final String TAG = "CopySpeechPlayback";

    public static final String ACTION_READ_ALOUD = "com.copyspeech.tts.action.READ_ALOUD";
    public static final String EXTRA_READ_TEXT = "com.copyspeech.tts.extra.READ_TEXT";
    public static final String EXTRA_READ_NONCE = "com.copyspeech.tts.extra.READ_NONCE";

    private static final String INTENT_PREFS = "copyspeech_intents";
    /** Comma-separated nonces of the selections accepted lately (see PlaybackRules.isNewIntentNonce). */
    private static final String KEY_SEEN_NONCES = "seenReadNonces";

    // Service, binding and pendingCalls are used on the main thread only.
    private final Handler mainHandler = new Handler(Looper.getMainLooper());
    /** Shared with the hold notification, which discards a selection the user stopped before it began. */
    private static final Object intentLock = new Object();
    private final Queue<Runnable> pendingCalls = new ArrayDeque<>();

    @Nullable
    private static String pendingText;
    private static long pendingSeq = 0;

    /** The hold's Stop before the WebView consumed a selection: the selection must not be read later. */
    static void discardPendingText() {
        synchronized (intentLock) {
            pendingText = null;
        }
    }

    @Nullable
    private volatile PlaybackService service;
    private volatile boolean binding = false;

    @Override
    public void load() {
        PlaybackEvents.INSTANCE.addSink(this);
    }

    @Override
    protected void handleOnNewIntent(Intent intent) {
        if (intent == null) return;
        String action = intent.getAction();
        if (ACTION_READ_ALOUD.equals(action)) {
            CharSequence text = intent.getCharSequenceExtra(EXTRA_READ_TEXT);
            String nonce = intent.getStringExtra(EXTRA_READ_NONCE);
            intent.removeExtra(EXTRA_READ_TEXT);
            intent.removeExtra(EXTRA_READ_NONCE);
            if (text == null || text.toString().trim().isEmpty()) return;
            if (!acceptNonce(nonce)) return;
            deliverPendingText(text.toString());
        } else if (Intent.ACTION_SEND.equals(action)) {
            // Share sheet target: any app may share plain text with CopySpeech, like a selection.
            CharSequence text = intent.getCharSequenceExtra(Intent.EXTRA_TEXT);
            intent.removeExtra(Intent.EXTRA_TEXT);
            if (text == null || text.toString().trim().isEmpty()) return;
            deliverPendingText(text.toString());
        }
    }

    /** Queues text for the WebView to read and tells it that a selection or share arrived. */
    private void deliverPendingText(String text) {
        long seq;
        synchronized (intentLock) {
            pendingText = text;
            pendingSeq += 1;
            seq = pendingSeq;
        }
        JSObject event = new JSObject();
        event.put("seq", seq);
        notifyListeners("readingIntent", event);
    }

    /**
     * A selection is delivered once. After process death the system re-delivers the
     * last activity intent (with its extras), so the nonce of the last one consumed is persisted.
     */
    private boolean acceptNonce(@Nullable String nonce) {
        // Without a nonce a foreign app could start MainActivity with READ_ALOUD and have arbitrary text read.
        if (!PlaybackRules.hasNonce(nonce)) return false;
        SharedPreferences prefs = getContext().getSharedPreferences(INTENT_PREFS, Context.MODE_PRIVATE);
        String seen = prefs.getString(KEY_SEEN_NONCES, null);
        if (!PlaybackRules.isNewIntentNonce(seen, nonce)) return false;
        // commit(), not apply(): the nonce must reach disk before a process death can happen.
        prefs.edit().putString(KEY_SEEN_NONCES, PlaybackRules.rememberNonce(seen, nonce)).commit();
        return true;
    }

    @Override
    public void onPlaybackEvent(String state, long readingId, String message) {
        JSObject data = new JSObject();
        data.put("state", state);
        if (readingId >= 0) {
            data.put("readingId", readingId);
        } else {
            data.put("readingId", JSONObject.NULL);
        }
        if (message != null) data.put("message", message);
        notifyListeners("stateChanged", data);
    }

    @Override
    public void onProgressEvent(long readingId, long seq, long positionMs, long durationMs, boolean playing) {
        JSObject data = new JSObject();
        data.put("readingId", readingId);
        data.put("seq", seq);
        data.put("positionMs", positionMs);
        data.put("durationMs", durationMs);
        data.put("playing", playing);
        notifyListeners("progressChanged", data);
    }

    // ---- Plugin methods (Capacitor plugin thread) ----

    @PluginMethod
    public void consumePendingText(PluginCall call) {
        String text;
        synchronized (intentLock) {
            text = pendingText;
            pendingText = null;
        }
        if (text == null) SynthesisHoldService.clearRefusal();
        JSObject result = new JSObject();
        result.put("text", text != null ? text : JSONObject.NULL);
        call.resolve(result);
    }

    @PluginMethod
    public void setSpeed(PluginCall call) {
        Double value = call.getDouble("speed", 1.0);
        final float speed = value != null ? value.floatValue() : 1.0f;
        withService(service -> service.setSpeed(speed));
        call.resolve();
    }

    @PluginMethod
    public void begin(PluginCall call) {
        Long readingId = PlaybackRules.toWholeNumber(call.getData().opt("readingId"));
        if (readingId == null) {
            call.reject("begin needs readingId");
            return;
        }
        final long id = readingId;
        if (SynthesisHoldService.consumeRefusedBegin()) {
            // The user stopped this selection from the hold notification before it began: refuse, and tell the UI.
            Log.i(TAG, "begin refused: selection was stopped before it began (readingId=" + id + ")");
            PlaybackEvents.INSTANCE.emit("idle", id, null);
            call.resolve();
            return;
        }
        // Holds the process while the WebView synthesizes this reading (no-op when the hold is already up).
        SynthesisHoldService.claim(getContext(), id);
        // Runs in call order with stop and enqueue, so a Stop sent before this Play cannot leave the service stopped.
        withService(service -> {
            // A refused start is not fatal here: the service is bound and was held while the app was visible.
            startService();
            service.begin(id);
        });
        call.resolve();
    }

    @PluginMethod
    public void enqueue(PluginCall call) {
        Long readingId = PlaybackRules.toWholeNumber(call.getData().opt("readingId"));
        Long seq = PlaybackRules.toWholeNumber(call.getData().opt("seq"));
        String encoded = call.getString("pcm16Base64");
        Object rateValue = call.getData().opt("sampleRate");
        Long sampleRate = rateValue == null ? Long.valueOf(24000) : PlaybackRules.toWholeNumber(rateValue);
        if (readingId == null || seq == null || seq < 0 || encoded == null || sampleRate == null
                || sampleRate <= 0 || sampleRate > Integer.MAX_VALUE) {
            call.reject("enqueue needs readingId, seq, pcm16Base64 and sampleRate");
            return;
        }
        final byte[] pcm16;
        try {
            pcm16 = Base64.decode(encoded, Base64.DEFAULT);
        } catch (IllegalArgumentException error) {
            call.reject("pcm16Base64 is not valid base64");
            return;
        }
        if (pcm16.length == 0) {
            call.resolve();
            return;
        }

        final long id = readingId;
        final long sequence = seq;
        final int rate = sampleRate.intValue();
        withService(service -> service.enqueue(id, sequence, pcm16, rate));
        call.resolve();
    }

    @PluginMethod
    public void finishReading(PluginCall call) {
        Long readingId = PlaybackRules.toWholeNumber(call.getData().opt("readingId"));
        if (readingId == null) {
            call.reject("finishReading needs readingId");
            return;
        }
        final long id = readingId;
        SynthesisHoldService.release(id);
        withService(service -> service.finishReading(id));
        call.resolve();
    }

    @PluginMethod
    public void pause(PluginCall call) {
        withService(PlaybackService::pause);
        call.resolve();
    }

    @PluginMethod
    public void resume(PluginCall call) {
        withService(PlaybackService::resume);
        call.resolve();
    }

    @PluginMethod
    public void stop(PluginCall call) {
        SynthesisHoldService.releaseAll();
        withService(PlaybackService::stop);
        call.resolve();
    }

    @PluginMethod
    public void requestNotificationPermission(PluginCall call) {
        if (Build.VERSION.SDK_INT < 33) {
            JSObject result = new JSObject();
            result.put("granted", true);
            call.resolve(result);
            return;
        }
        if (getPermissionState("notifications") == PermissionState.GRANTED) {
            JSObject result = new JSObject();
            result.put("granted", true);
            call.resolve(result);
            return;
        }
        requestPermissionForAlias("notifications", call, "notificationPermissionCallback");
    }

    @PermissionCallback
    public void notificationPermissionCallback(PluginCall call) {
        JSObject result = new JSObject();
        result.put("granted", getPermissionState("notifications") == PermissionState.GRANTED);
        call.resolve(result);
    }

    /** Opens Android's notification settings for this app (the Settings screen shortcut). */
    @PluginMethod
    public void openNotificationSettings(PluginCall call) {
        try {
            Intent settings = new Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS);
            settings.putExtra(Settings.EXTRA_APP_PACKAGE, getContext().getPackageName());
            settings.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            getContext().startActivity(settings);
            call.resolve();
        } catch (RuntimeException error) {
            call.reject("Could not open notification settings", error);
        }
    }

    @Override
    protected void handleOnDestroy() {
        PlaybackEvents.INSTANCE.removeSink(this);
        // The WebView that synthesizes the reading is going away: nothing holds the process for it any more.
        SynthesisHoldService.releaseAll();
        // Let the queue drain and finish.
        PlaybackService bound = service;
        if (bound != null) bound.onWebViewGone();
        service = null;
        pendingCalls.clear();
        mainHandler.post(() -> {
            try {
                getContext().unbindService(connection);
            } catch (RuntimeException ignored) {
                // Never bound, or the bridge context is already gone.
            }
            binding = false;
        });
    }

    // ---- service binding (main thread) ----

    private interface ServiceAction {
        void run(PlaybackService service);
    }

    private final ServiceConnection connection = new ServiceConnection() {
        @Override
        public void onServiceConnected(ComponentName name, IBinder binder) {
            service = ((PlaybackService.LocalBinder) binder).getService();
            binding = false;
            Runnable next;
            while ((next = pendingCalls.poll()) != null) {
                next.run();
            }
        }

        @Override
        public void onServiceDisconnected(ComponentName name) {
            service = null;
        }
    };

    /** Starts the service as a started service. Called from the visible app at the start of a reading. */
    private boolean startService() {
        try {
            Context context = getContext();
            context.startService(new Intent(context, PlaybackService.class));
            return true;
        } catch (RuntimeException error) {
            Log.e(TAG, "Could not start playback service", error);
            return false;
        }
    }

    private void withService(final ServiceAction action) {
        mainHandler.post(() -> {
            PlaybackService bound = service;
            if (bound != null) {
                action.run(bound);
                return;
            }
            pendingCalls.add(() -> {
                PlaybackService later = service;
                if (later != null) action.run(later);
            });
            if (!binding) {
                binding = true;
                Context context = getContext();
                Intent bindIntent = new Intent(context, PlaybackService.class).setAction(PlaybackService.ACTION_BIND);
                context.bindService(bindIntent, connection, Context.BIND_AUTO_CREATE);
            }
        });
    }
}
