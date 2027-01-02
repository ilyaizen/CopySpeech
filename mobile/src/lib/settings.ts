import { DEFAULT_VOICE_ID, isVoiceId } from "./voices";
import { isObjectTag, type ParsedJson } from "./untrusted";

export const SETTINGS_KEY = "copyspeech.mobile.settings.v1";
export const SPEED_MIN = 0.5;
export const SPEED_MAX = 2.0;
export const SPEED_DEFAULT = 1.0;
export const SPEED_STEP = 0.05;

/** The theme choices. "system" follows the device's light or dark setting. */
export const THEME_PREFERENCES = ["system", "light", "dark"] as const;
export type ThemePreference = (typeof THEME_PREFERENCES)[number];
export const THEME_DEFAULT: ThemePreference = "system";

/** Reading text sizes, smallest to largest. */
export const TEXT_SCALES = ["small", "medium", "large", "xlarge"] as const;
export type TextScale = (typeof TEXT_SCALES)[number];
export const TEXT_SCALE_DEFAULT: TextScale = "medium";

export const CAPTIONS_DEFAULT = true;

/** How the word being spoken is marked on the reading screen. */
export const HIGHLIGHT_STYLES = ["pill", "underline", "color"] as const;
export type HighlightStyle = (typeof HIGHLIGHT_STYLES)[number];
export const HIGHLIGHT_DEFAULT: HighlightStyle = "pill";

export interface ReadingSettings {
  voiceId: string;
  speed: number;
  theme: ThemePreference;
  textScale: TextScale;
  /** Highlights the word being spoken while a reading plays. */
  captions: boolean;
  /** The caption style: a filled pill, an underline, or coloured text. */
  highlight: HighlightStyle;
}

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

const THEME_SET: ReadonlySet<string> = new Set(THEME_PREFERENCES);
const TEXT_SCALE_SET: ReadonlySet<string> = new Set(TEXT_SCALES);
const HIGHLIGHT_SET: ReadonlySet<string> = new Set(HIGHLIGHT_STYLES);

export function isThemePreference(value: string | undefined): value is ThemePreference {
  return value !== undefined && THEME_SET.has(value);
}

export function isTextScale(value: string | undefined): value is TextScale {
  return value !== undefined && TEXT_SCALE_SET.has(value);
}

export function isHighlightStyle(value: string | undefined): value is HighlightStyle {
  return value !== undefined && HIGHLIGHT_SET.has(value);
}

export function defaultSettings(): ReadingSettings {
  return {
    voiceId: DEFAULT_VOICE_ID,
    speed: SPEED_DEFAULT,
    theme: THEME_DEFAULT,
    textScale: TEXT_SCALE_DEFAULT,
    captions: CAPTIONS_DEFAULT,
    highlight: HIGHLIGHT_DEFAULT
  };
}

export function clampSpeed(value: number): number {
  if (!Number.isFinite(value)) return SPEED_DEFAULT;
  const clamped = Math.min(SPEED_MAX, Math.max(SPEED_MIN, value));
  return Math.round(clamped * 100) / 100;
}

export function normalizeSettings(raw: ParsedJson): ReadingSettings {
  const settings = defaultSettings();
  if (isObjectTag(raw)) {
    // SAFETY: the prototype tag above establishes a plain object; each field read below is checked before use.
    const candidate = raw as Partial<ReadingSettings>;
    if (isVoiceId(candidate.voiceId)) {
      settings.voiceId = candidate.voiceId;
    }
    const speed = candidate.speed;
    if (speed !== undefined && Number.isFinite(speed)) {
      settings.speed = clampSpeed(speed);
    }
    if (isThemePreference(candidate.theme)) {
      settings.theme = candidate.theme;
    }
    if (isTextScale(candidate.textScale)) {
      settings.textScale = candidate.textScale;
    }
    if (candidate.captions === true || candidate.captions === false) {
      settings.captions = candidate.captions;
    }
    if (isHighlightStyle(candidate.highlight)) {
      settings.highlight = candidate.highlight;
    }
  }
  return settings;
}

export function browserStorage(): StorageLike | null {
  try {
    // An absent global throws ReferenceError here, which the catch turns into null.
    return localStorage;
  } catch {
    // Storage can be missing or throw in restricted WebView states; fall back to defaults.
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

export function saveSettings(
  settings: ReadingSettings,
  storage: StorageLike | null = browserStorage()
): void {
  if (!storage) return;
  try {
    storage.setItem(SETTINGS_KEY, JSON.stringify(normalizeSettings(settings)));
  } catch {
    // A full or unavailable localStorage must not break reading.
  }
}
