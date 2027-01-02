package com.copyspeech.tts;

import android.content.ClipData;
import android.content.ClipboardManager;
import android.content.Context;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import org.json.JSONObject;

/**
 * Reads the clipboard for the launcher's Paste button. Android 10+ allows a read
 * only while the app is in front with focus, which is when the button is tapped.
 */
@CapacitorPlugin(name = "CopySpeechClipboard")
public class ClipboardPlugin extends Plugin {

    @PluginMethod
    public void readText(PluginCall call) {
        String text = null;
        try {
            ClipboardManager manager =
                    (ClipboardManager) getContext().getSystemService(Context.CLIPBOARD_SERVICE);
            ClipData clip = manager == null ? null : manager.getPrimaryClip();
            if (clip != null && clip.getItemCount() > 0) {
                CharSequence value = clip.getItemAt(0).coerceToText(getContext());
                if (value != null) text = value.toString();
            }
        } catch (RuntimeException error) {
            // A missing or restricted clipboard reads as empty; the button then does nothing.
            text = null;
        }
        JSObject result = new JSObject();
        result.put("text", text == null || text.isEmpty() ? JSONObject.NULL : text);
        call.resolve(result);
    }
}
