import { describe, expect, it } from "vite-plus/test";
import {
  CAPTIONS_DEFAULT,
  SETTINGS_KEY,
  SPEED_DEFAULT,
  SPEED_MAX,
  SPEED_MIN,
  TEXT_SCALE_DEFAULT,
  THEME_DEFAULT,
  clampSpeed,
  defaultSettings,
  isTextScale,
  isThemePreference,
  loadSettings,
  normalizeSettings,
  saveSettings,
  type StorageLike
} from "../settings";
import { DEFAULT_VOICE_ID, VOICE_IDS } from "../voices";

class MemoryStorage implements StorageLike {
  values = new Map<string, string>();
  getItem(key: string): string | null {
    return this.values.get(key) ?? null;
  }
  setItem(key: string, value: string): void {
    this.values.set(key, value);
  }
}

describe("settings persistence", () => {
  it("defaults to Kenzie at 1.0x, system theme, medium text and captions on", () => {
    expect(defaultSettings()).toEqual({
      voiceId: "s057b",
      speed: 1.0,
      theme: "system",
      textScale: "medium",
      captions: true
    });
    expect(loadSettings(new MemoryStorage())).toEqual({
      voiceId: DEFAULT_VOICE_ID,
      speed: SPEED_DEFAULT,
      theme: THEME_DEFAULT,
      textScale: TEXT_SCALE_DEFAULT,
      captions: CAPTIONS_DEFAULT
    });
    expect(VOICE_IDS).toHaveLength(10);
    expect(DEFAULT_VOICE_ID).toBe("s057b");
  });

  it("round-trips voice, speed and the new settings through storage", () => {
    const storage = new MemoryStorage();
    const settings = {
      voiceId: "d03",
      speed: 1.35,
      theme: "dark" as const,
      textScale: "xlarge" as const,
      captions: false
    };
    saveSettings(settings, storage);
    expect(storage.getItem(SETTINGS_KEY)).toContain("d03");
    expect(loadSettings(storage)).toEqual(settings);
  });

  it("migrates settings saved before theme, text size and captions existed", () => {
    const storage = new MemoryStorage();
    storage.setItem(SETTINGS_KEY, JSON.stringify({ voiceId: "d03", speed: 0.8 }));
    expect(loadSettings(storage)).toEqual({
      voiceId: "d03",
      speed: 0.8,
      theme: "system",
      textScale: "medium",
      captions: true
    });
  });

  it("falls back to defaults for invalid theme, text size and captions values", () => {
    expect(normalizeSettings({ theme: "sepia", textScale: "huge", captions: "yes" })).toEqual(
      defaultSettings()
    );
    expect(normalizeSettings({ theme: 1, textScale: null, captions: 0 })).toEqual(
      defaultSettings()
    );
    expect(
      normalizeSettings({ theme: "light", textScale: "small", captions: false })
    ).toMatchObject({ theme: "light", textScale: "small", captions: false });
    expect(isThemePreference("system")).toBe(true);
    expect(isThemePreference("auto")).toBe(false);
    expect(isTextScale("xlarge")).toBe(true);
    expect(isTextScale("xxlarge")).toBe(false);
  });

  it("clamps speed to 0.5-2.0 and falls back on invalid values", () => {
    expect(clampSpeed(0.1)).toBe(SPEED_MIN);
    expect(clampSpeed(9)).toBe(SPEED_MAX);
    expect(clampSpeed(Number.NaN)).toBe(SPEED_DEFAULT);
    expect(clampSpeed(1.234)).toBe(1.23);
    expect(normalizeSettings({ voiceId: "nope", speed: 3 })).toEqual({
      ...defaultSettings(),
      voiceId: "s057b",
      speed: 2
    });
    expect(normalizeSettings({ voiceId: "x328", speed: "fast" })).toEqual({
      ...defaultSettings(),
      voiceId: "x328",
      speed: 1
    });
    expect(normalizeSettings(null)).toEqual(defaultSettings());
  });

  it("recovers from corrupt stored JSON", () => {
    const storage = new MemoryStorage();
    storage.setItem(SETTINGS_KEY, "{not json");
    expect(loadSettings(storage)).toEqual(defaultSettings());
  });

  it("survives missing or throwing storage", () => {
    expect(loadSettings(null)).toEqual(defaultSettings());
    const throwing: StorageLike = {
      getItem() {
        throw new Error("denied");
      },
      setItem() {
        throw new Error("quota");
      }
    };
    expect(loadSettings(throwing)).toEqual(defaultSettings());
    expect(() =>
      saveSettings({ ...defaultSettings(), voiceId: "w602", speed: 0.75 }, throwing)
    ).not.toThrow();
  });
});
