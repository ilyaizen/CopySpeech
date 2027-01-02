package com.copyspeech.tts;

import android.content.res.Configuration;
import android.os.Bundle;

import androidx.activity.OnBackPressedCallback;

import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {

    @Override
    public void onCreate(Bundle savedInstanceState) {
        registerPlugin(CopySpeechPlaybackPlugin.class);
        registerPlugin(ClipboardPlugin.class);
        registerPlugin(ThemePlugin.class);
        super.onCreate(savedInstanceState);
        // SystemBars posts its device-theme style while the plugins load; repaint after it runs.
        getWindow().getDecorView().post(() -> ThemePlugin.restore(this));

        getOnBackPressedDispatcher().addCallback(this, new OnBackPressedCallback(true) {
            @Override
            public void handleOnBackPressed() {
                // While a reading is active, Back leaves the app in the background
                // so the WebView keeps synthesizing and the notification keeps playing.
                if (PlaybackService.isReadingActive()) {
                    moveTaskToBack(true);
                    return;
                }
                // Let the WebView close an open screen (settings) first. It answers "true" when it handled Back.
                if (getBridge() == null || getBridge().getWebView() == null) {
                    exitApp();
                    return;
                }
                getBridge().getWebView().evaluateJavascript(
                        "(window.__copyspeechHandleBack && window.__copyspeechHandleBack()) ? true : false",
                        result -> {
                            if (!"true".equals(result)) {
                                exitApp();
                            }
                        });
            }

            private void exitApp() {
                setEnabled(false);
                getOnBackPressedDispatcher().onBackPressed();
            }
        });
    }

    @Override
    public void onConfigurationChanged(Configuration newConfig) {
        super.onConfigurationChanged(newConfig);
        // SystemBars re-applies the device theme on configuration changes; restore the app theme.
        ThemePlugin.restore(this);
    }
}
