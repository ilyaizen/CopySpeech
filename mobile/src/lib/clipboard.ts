// Reads plain text from the clipboard for the launcher's Paste button. In the
// Android WebView `registerPlugin` resolves to ClipboardPlugin.java, which
// reads the clipboard while the app is in front (all Android 10+ allows).
import { registerPlugin } from "@capacitor/core";
import { isNativeAndroid } from "./playback/index";

interface NativeClipboardPlugin {
  readText(): Promise<{ text: string | null }>;
}

const NativeClipboard = registerPlugin<NativeClipboardPlugin>("CopySpeechClipboard");

/** Returns the clipboard text, or null when the clipboard is empty or unreadable. */
export async function readClipboardText(): Promise<string | null> {
  try {
    if (isNativeAndroid()) {
      const result = await NativeClipboard.readText();
      return result.text ?? null;
    }
    if (navigator.clipboard?.readText) {
      const text = await navigator.clipboard.readText();
      return text || null;
    }
  } catch {
    // Denied or unavailable: the Paste button simply leaves the text box as it is.
  }
  return null;
}
