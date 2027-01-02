// Paints the window behind the Android status and navigation bars with the app background
// and sets the bar icon colour to match. In the Android WebView `registerPlugin` resolves to
// ThemePlugin.java.
import { registerPlugin } from "@capacitor/core";
import { isNativeAndroid } from "./playback/index";

export interface NativeThemePlugin {
  setTheme(options: { color: string; dark: boolean }): Promise<void>;
}

const NativeTheme = registerPlugin<NativeThemePlugin>("CopySpeechTheme");

/** Formats an sRGB triple as #rrggbb. */
export function toHexColor(red: number, green: number, blue: number): string {
  return `#${[red, green, blue].map((channel) => channel.toString(16).padStart(2, "0")).join("")}`;
}

// A sentinel colour that a valid CSS colour never leaves in the canvas; an invalid colour is ignored, so the sentinel stays.
const SENTINEL = "#010203";

/**
 * The current --background token as #rrggbb. The canvas converts any CSS colour
 * (including oklch) to sRGB; null when the token is missing or not a colour.
 */
export function backgroundHex(doc: Document): string | null {
  const value = getComputedStyle(doc.documentElement).getPropertyValue("--background").trim();
  if (!value) return null;
  const context = doc.createElement("canvas").getContext("2d");
  if (!context) return null;
  context.fillStyle = SENTINEL;
  context.fillRect(0, 0, 1, 1);
  context.fillStyle = value;
  context.fillRect(0, 0, 1, 1);
  const [red, green, blue] = context.getImageData(0, 0, 1, 1).data;
  if (red === 1 && green === 2 && blue === 3) return null;
  return toHexColor(red, green, blue);
}

/** Sends the resolved theme's background and icon colour to the window. Does nothing outside the Android app. */
export async function syncNativeTheme(doc: Document, dark: boolean): Promise<void> {
  if (!isNativeAndroid()) return;
  const color = backgroundHex(doc);
  if (!color) return;
  await NativeTheme.setTheme({ color, dark }).catch(() => {});
}
