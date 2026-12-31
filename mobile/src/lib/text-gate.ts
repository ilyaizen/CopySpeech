export const ENGLISH_ONLY_MESSAGE = "Kale speaks English only.";
export const EMPTY_MESSAGE = "Enter or select some text to read.";

export type GateResult =
  | { ok: true }
  | { ok: false; reason: "empty" | "non-latin"; message: string };

// Kale TTS speaks English only. Any Latin letter passes; text without a single
// Latin letter (Hebrew, Arabic, Greek, digits, punctuation only) is refused
// with the message instead of falling back to another voice.
const LATIN_LETTER = /\p{Script=Latin}/u;

export function gateText(text: string): GateResult {
  if (text.trim().length === 0) {
    return { ok: false, reason: "empty", message: EMPTY_MESSAGE };
  }
  if (!LATIN_LETTER.test(text)) {
    return { ok: false, reason: "non-latin", message: ENGLISH_ONLY_MESSAGE };
  }
  return { ok: true };
}
