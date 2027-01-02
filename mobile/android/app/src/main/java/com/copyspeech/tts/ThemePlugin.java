package com.copyspeech.tts;

import android.graphics.Color;
import android.view.View;

import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

/**
 * Paints the window behind the system bars with the app's theme background.
 * SystemBars only changes the icon style; the strips behind the status and
 * navigation bars come from the window, which follows the system theme unless set here.
 */
@CapacitorPlugin(name = "CopySpeechTheme")
public class ThemePlugin extends Plugin {

    @PluginMethod
    public void setBackground(PluginCall call) {
        final String color = call.getString("color");
        final int parsed;
        try {
            parsed = Color.parseColor(color == null ? "" : color);
        } catch (IllegalArgumentException error) {
            call.reject("Expected a #rrggbb color.");
            return;
        }
        getActivity().runOnUiThread(() -> {
            View decor = getActivity().getWindow().getDecorView();
            decor.setBackgroundColor(parsed);
            call.resolve();
        });
    }
}
