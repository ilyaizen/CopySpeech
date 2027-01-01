package com.copyspeech.tts;

import android.app.Activity;
import android.content.Intent;
import android.os.Bundle;

import java.util.UUID;

/**
 * Entry point for the selection toolbar's "Read aloud" action
 * (ACTION_PROCESS_TEXT). Forwards the selected text to MainActivity as a
 * reading intent and closes immediately.
 */
public class ProcessTextActivity extends Activity {

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        handle(getIntent());
        finish();
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        handle(intent);
        finish();
    }

    private void handle(Intent intent) {
        if (intent == null || !Intent.ACTION_PROCESS_TEXT.equals(intent.getAction())) return;
        CharSequence text = intent.getCharSequenceExtra(Intent.EXTRA_PROCESS_TEXT);
        if (text == null || text.toString().trim().isEmpty()) return;
        // This activity is in front now, so the hold service may start; the WebView takes over with begin().
        SynthesisHoldService.hold(this);
        Intent reading = new Intent(this, MainActivity.class);
        reading.setAction(CopySpeechPlaybackPlugin.ACTION_READ_ALOUD);
        reading.putExtra(CopySpeechPlaybackPlugin.EXTRA_READ_TEXT, text.toString());
        // A fresh nonce per selection, so two identical selections in a row both read.
        reading.putExtra(CopySpeechPlaybackPlugin.EXTRA_READ_NONCE, UUID.randomUUID().toString());
        reading.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_SINGLE_TOP);
        startActivity(reading);
    }
}
