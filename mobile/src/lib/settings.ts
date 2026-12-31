import { DEFAULT_VOICE_ID, VOICE_IDS } from "./voices";

export const SETTINGS_KEY = "copyspeech.mobile.settings.v1";
export const SPEED_MIN = 0.5;
export const SPEED_MAX = 2.0;
export const SPEED_DEFAULT = 1.0;
export const SPEED_STEP = 0.05;

export interface ReadingSettings {
  voiceId: string;
  speed: number;
}

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

export function defaultSettings(): ReadingSettings {
  return { voiceId: DEFAULT_VOICE_ID, speed: SPEED_DEFAULT };
}

export function clampSpeed(value: number): number {
  if (!Number.isFinite(value)) return SPEED_DEFAULT;
  const clamped = Math.min(SPEED_MAX, Math.max(SPEED_MIN, value));
  return Math.round(clamped * 100) / 100;
}

export function normalizeSettings(raw: unknown): ReadingSettings {
  const settings = defaultSettings();
  if (raw && typeof raw === "object") {
    const candidate = raw as Partial<ReadingSettings>;
    if (typeof candidate.voiceId === "string" && (VOICE_IDS as readonly string[]).includes(candidate.voiceId)) {
      settings.voiceId = candidate.voiceId;
    }
    if (typeof candidate.speed === "number") {
      settings.speed = clampSpeed(candidate.speed);
    }
  }
  return settings;
}

function browserStorage(): StorageLike | null {
  try {
    if (typeof localStorage !== "undefined") return localStorage;
  } catch {
    // Storage can throw in restricted WebView states; fall back to defaults.
  }
  return null;
}

export function loadSettings(storage: StorageLike | null = browserStorage()): ReadingSettings {
  if (!storage) return defaultSettings();
  try {
    const raw = storage.getItem(SETTINGS_KEY);
    if (!raw) return defaultSettings();
    return normalizeSettings(JSON.parse(raw));
  } catch {
    return defaultSettings();
  }
}

export function saveSettings(settings: ReadingSettings, storage: StorageLike | null = browserStorage()): void {
  if (!storage) return;
  try {
    storage.setItem(SETTINGS_KEY, JSON.stringify(normalizeSettings(settings)));
  } catch {
    // A full or unavailable localStorage must not break reading.
  }
}
