export const ENGLISH_ONLY_MESSAGE = "Kale speaks English only.";
export const EMPTY_MESSAGE = "Enter or select some text to read.";

export type GateResult =
  | { ok: true }
  | { ok: false; reason: "empty" | "non-latin"; message: string };

// Kale TTS speaks English only. Text is refused only when it has letters and
// the non-Latin letters are the majority. Digits, emoji and punctuation are not
// letters and are spoken; mostly-English text with a few other letters is spoken.
const LETTER = /\p{L}/u;
const LATIN_LETTER = /\p{Script=Latin}/u;

export function gateText(text: string): GateResult {
  if (text.trim().length === 0) {
    return { ok: false, reason: "empty", message: EMPTY_MESSAGE };
  }
  let latin = 0;
  let other = 0;
  for (const char of text) {
    if (!LETTER.test(char)) continue;
    if (LATIN_LETTER.test(char)) latin++;
    else other++;
  }
  if (other > latin) {
    return { ok: false, reason: "non-latin", message: ENGLISH_ONLY_MESSAGE };
  }
  return { ok: true };
}
