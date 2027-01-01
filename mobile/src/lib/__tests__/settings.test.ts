import { describe, expect, it } from "vite-plus/test";
import {
  SETTINGS_KEY,
  SPEED_DEFAULT,
  SPEED_MAX,
  SPEED_MIN,
  clampSpeed,
  defaultSettings,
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
  it("defaults to Kenzie at 1.0x", () => {
    expect(defaultSettings()).toEqual({ voiceId: "s057b", speed: 1.0 });
    expect(loadSettings(new MemoryStorage())).toEqual({
      voiceId: DEFAULT_VOICE_ID,
      speed: SPEED_DEFAULT
    });
    expect(VOICE_IDS).toHaveLength(10);
    expect(DEFAULT_VOICE_ID).toBe("s057b");
  });

  it("round-trips voice and speed through storage", () => {
    const storage = new MemoryStorage();
    saveSettings({ voiceId: "d03", speed: 1.35 }, storage);
    expect(storage.getItem(SETTINGS_KEY)).toContain("d03");
    expect(loadSettings(storage)).toEqual({ voiceId: "d03", speed: 1.35 });
  });

  it("clamps speed to 0.5-2.0 and falls back on invalid values", () => {
    expect(clampSpeed(0.1)).toBe(SPEED_MIN);
    expect(clampSpeed(9)).toBe(SPEED_MAX);
    expect(clampSpeed(Number.NaN)).toBe(SPEED_DEFAULT);
    expect(clampSpeed(1.234)).toBe(1.23);
    expect(normalizeSettings({ voiceId: "nope", speed: 3 })).toEqual({
      voiceId: "s057b",
      speed: 2
    });
    expect(normalizeSettings({ voiceId: "x328", speed: "fast" })).toEqual({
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
    expect(() => saveSettings({ voiceId: "w602", speed: 0.75 }, throwing)).not.toThrow();
  });
});
