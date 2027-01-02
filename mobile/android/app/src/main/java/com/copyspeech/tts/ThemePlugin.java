package com.copyspeech.tts;

import android.app.Activity;
import android.content.Context;
import android.content.SharedPreferences;
import android.graphics.Color;
import android.view.View;
import android.view.Window;

import androidx.core.view.WindowCompat;
import androidx.core.view.WindowInsetsControllerCompat;

import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

/**
 * Paints the window strips behind the Android system bars with the app's theme background and
 * sets the system bar icons to match.
 *
 * <p>Capacitor's SystemBars plugin fills those strips with the window background of the
 * activity's day/night theme, which follows the device rather than the app's theme setting, and
 * it re-applies that device theme on start and on every configuration change. So this plugin
 * owns both the strips and the icons: it remembers the last resolved app theme in
 * SharedPreferences, MainActivity re-applies it after those resets, and the app calls setTheme
 * whenever its theme changes.
 */
@CapacitorPlugin(name = "CopySpeechTheme")
public class ThemePlugin extends Plugin {

    private static final String PREFS = "copyspeech_theme";
    private static final String KEY_COLOR = "color";
    private static final String KEY_DARK = "dark";

    @PluginMethod
    public void setTheme(PluginCall call) {
        final String color = call.getString("color");
        final Boolean dark = call.getBoolean("dark");
        final int parsed;
        try {
            parsed = Color.parseColor(color == null ? "" : color);
        } catch (IllegalArgumentException error) {
            call.reject("Expected a #rrggbb color.");
            return;
        }
        if (dark == null) {
            call.reject("dark is required.");
            return;
        }
        boolean isDark = dark;
        getContext()
                .getSharedPreferences(PREFS, Context.MODE_PRIVATE)
                .edit()
                .putString(KEY_COLOR, color)
                .putBoolean(KEY_DARK, isDark)
                .apply();
        getActivity().runOnUiThread(() -> {
            apply(getActivity(), parsed, isDark);
            call.resolve();
        });
    }

    /** Re-applies the last app theme after SystemBars reset the strips and icons to the device theme. */
    static void restore(Activity activity) {
        if (activity == null || activity.getWindow() == null) return;
        SharedPreferences prefs = activity.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
        String color = prefs.getString(KEY_COLOR, null);
        if (color == null) return;
        int parsed;
        try {
            parsed = Color.parseColor(color);
        } catch (IllegalArgumentException error) {
            return;
        }
        apply(activity, parsed, prefs.getBoolean(KEY_DARK, false));
    }

    private static void apply(Activity activity, int color, boolean dark) {
        Window window = activity.getWindow();
        if (window == null) return;
        View decor = window.getDecorView();
        decor.setBackgroundColor(color);
        WindowInsetsControllerCompat bars = WindowCompat.getInsetsController(window, decor);
        bars.setAppearanceLightStatusBars(!dark);
        bars.setAppearanceLightNavigationBars(!dark);
    }
}
