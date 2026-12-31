package com.copyspeech.tts;

import android.Manifest;
import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.content.ServiceConnection;
import android.os.Build;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;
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
 * delivers text from the "Read aloud" selection action (ACTION_PROCESS_TEXT).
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

    private final Handler mainHandler = new Handler(Looper.getMainLooper());
    private final Object intentLock = new Object();
    private final Queue<Runnable> pendingCalls = new ArrayDeque<>();

    @Nullable
    private String pendingText;
    private long pendingSeq = 0;

    @Nullable
    private PlaybackService service;
    private boolean binding = false;
    private long startedForReading = -1;

    @Override
    public void load() {
        PlaybackEvents.INSTANCE.addSink(this);
    }

    @Override
    protected void handleOnNewIntent(Intent intent) {
        if (intent == null) return;
        if (!ACTION_READ_ALOUD.equals(intent.getAction())) return;
        CharSequence text = intent.getCharSequenceExtra(EXTRA_READ_TEXT);
        intent.removeExtra(EXTRA_READ_TEXT);
        if (text == null || text.toString().trim().isEmpty()) return;

        long seq;
        synchronized (intentLock) {
            pendingText = text.toString();
            pendingSeq += 1;
            seq = pendingSeq;
        }
        JSObject event = new JSObject();
        event.put("seq", seq);
        notifyListeners("readingIntent", event);
    }

    @Override
    public void onPlaybackEvent(String state, long readingId, String message) {
        if ("idle".equals(state) || "error".equals(state)) {
            startedForReading = -1;
        }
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

    // ---- Plugin methods (Capacitor plugin thread) ----

    @PluginMethod
    public void consumePendingText(PluginCall call) {
        String text;
        synchronized (intentLock) {
            text = pendingText;
            pendingText = null;
        }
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
    public void enqueue(PluginCall call) {
        Long readingId = call.getLong("readingId");
        String encoded = call.getString("pcm16Base64");
        Integer sampleRate = call.getInt("sampleRate", 24000);
        String text = call.getString("text", "");
        if (readingId == null || encoded == null || sampleRate == null || sampleRate <= 0) {
            call.reject("enqueue needs readingId, pcm16Base64 and sampleRate");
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
        final int rate = sampleRate;
        final String sentence = text != null ? text : "";
        if (id != startedForReading) {
            // Only start the service while the app is in front (reading start);
            // Media3 keeps it in the foreground while playback is ongoing.
            startService();
            startedForReading = id;
        }
        withService(service -> service.enqueue(id, pcm16, rate, sentence));
        call.resolve();
    }

    @PluginMethod
    public void finishReading(PluginCall call) {
        Long readingId = call.getLong("readingId");
        if (readingId == null) {
            call.reject("finishReading needs readingId");
            return;
        }
        final long id = readingId;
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
        startedForReading = -1;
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

    @Override
    protected void handleOnDestroy() {
        PlaybackEvents.INSTANCE.removeSink(this);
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

    private void startService() {
        try {
            Context context = getContext();
            context.startService(new Intent(context, PlaybackService.class));
        } catch (Exception error) {
            Log.e(TAG, "Could not start playback service", error);
        }
    }

    private void withService(final ServiceAction action) {
        mainHandler.post(() -> {
            if (service != null) {
                action.run(service);
                return;
            }
            pendingCalls.add(() -> {
                if (service != null) action.run(service);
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
