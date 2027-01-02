import { browserStorage, type StorageLike } from "./settings";
import { isObjectTag, isStringTag, type ParsedJson } from "./untrusted";

export const HISTORY_KEY = "copyspeech.mobile.history.v1";
/** How many recent readings are kept on the device. */
export const HISTORY_LIMIT = 20;

export interface HistoryEntry {
  /** The text of the reading, as it was read. */
  text: string;
  /** When the reading started, in ms since the epoch. */
  at: number;
}

/** Keeps only well-formed entries, drops duplicates and extra entries, and fills missing times. */
export function normalizeHistory(raw: ParsedJson): HistoryEntry[] {
  if (!Array.isArray(raw)) return [];
  const entries: HistoryEntry[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    if (!isObjectTag(item)) continue;
    // SAFETY: isObjectTag above establishes a plain object; both fields are checked before use.
    const candidate = item as { text?: ParsedJson; at?: ParsedJson };
    if (!isStringTag(candidate.text ?? null)) continue;
    const text = String(candidate.text);
    if (text.trim().length === 0 || seen.has(text)) continue;
    seen.add(text);
    const at = Number.isFinite(candidate.at) ? Number(candidate.at) : 0;
    entries.push({ text, at });
    if (entries.length >= HISTORY_LIMIT) break;
  }
  return entries;
}

export function loadHistory(storage: StorageLike | null = browserStorage()): HistoryEntry[] {
  if (!storage) return [];
  try {
    const raw = storage.getItem(HISTORY_KEY);
    if (!raw) return [];
    return normalizeHistory(JSON.parse(raw));
  } catch {
    return [];
  }
}

export function saveHistory(
  entries: readonly HistoryEntry[],
  storage: StorageLike | null = browserStorage()
): void {
  if (!storage) return;
  try {
    storage.setItem(HISTORY_KEY, JSON.stringify(entries.slice(0, HISTORY_LIMIT)));
  } catch {
    // A full or unavailable localStorage must not break reading.
  }
}

/**
 * Puts a reading at the front of the list. The same text moves up instead of
 * repeating, and the list never grows past HISTORY_LIMIT. Blank text is ignored.
 */
export function addHistory(
  entries: readonly HistoryEntry[],
  text: string,
  now: number = Date.now()
): HistoryEntry[] {
  if (text.trim().length === 0) return [...entries];
  const rest = entries.filter((entry) => entry.text !== text);
  return [{ text, at: now }, ...rest].slice(0, HISTORY_LIMIT);
}
