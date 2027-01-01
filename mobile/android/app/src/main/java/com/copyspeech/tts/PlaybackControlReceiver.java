package com.copyspeech.tts;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;

/**
 * Play/pause and Stop from our own notification. Not exported: only our PendingIntents (explicit component, immutable)
 * reach it. It calls the running PlaybackService in-process, so PlaybackService itself never needs to accept custom
 * start actions from other apps. Media card, Bluetooth and headset controls keep working through the media session.
 */
public class PlaybackControlReceiver extends BroadcastReceiver {

    static final String ACTION_TOGGLE = "com.copyspeech.tts.action.TOGGLE";
    static final String ACTION_STOP = "com.copyspeech.tts.action.STOP";

    @Override
    public void onReceive(Context context, Intent intent) {
        String action = intent != null ? intent.getAction() : null;
        if (ACTION_TOGGLE.equals(action)) {
            PlaybackService.togglePlaybackFromNotification();
        } else if (ACTION_STOP.equals(action)) {
            PlaybackService.stopFromNotification();
        }
    }
}
