// The key a shortcut capture stores. The layout decides what e.key holds: Shift+1 gives "!",
// a Hebrew layout gives "ש" on the A key, and Dvorak gives "'" on the Q key. A key is named by
// its physical position (e.code) only where e.key is not the layout's own character for a
// shortcut: a digit row key, a non-ASCII character, a dead key, or a US shifted symbol.
// Everything else keeps e.key, so each layout stores the character it types.

// Punctuation keys by position, as the unshifted US character.
const PUNCTUATION_BY_CODE = new Map<string, string>([
  ["Backquote", "`"],
  ["Backslash", "\\"],
  ["BracketLeft", "["],
  ["BracketRight", "]"],
  ["Comma", ","],
  ["Equal", "="],
  ["Minus", "-"],
  ["Period", "."],
  ["Quote", "'"],
  ["Semicolon", ";"],
  ["Slash", "/"]
]);

// What the US layout types with Shift on those same keys.
const US_SHIFTED_BY_CODE = new Map<string, string>([
  ["Backquote", "~"],
  ["Backslash", "|"],
  ["BracketLeft", "{"],
  ["BracketRight", "}"],
  ["Comma", "<"],
  ["Equal", "+"],
  ["Minus", "_"],
  ["Period", ">"],
  ["Quote", '"'],
  ["Semicolon", ":"],
  ["Slash", "?"]
]);

// A Hebrew layout has only two keys that type ASCII punctuation: its letters sit there.
const HEBREW_PUNCTUATION_LETTERS = new Map<string, string>([
  ["KeyQ", "/"],
  ["KeyW", "'"]
]);

export interface CapturedKeyEvent {
  key: string;
  code: string;
  shiftKey?: boolean;
}

/** The position name of a key: its letter, or its unshifted US punctuation character. */
function keyNameByPosition(code: string): string | null {
  const letter = /^Key([A-Z])$/.exec(code);
  if (letter) return letter[1];
  return PUNCTUATION_BY_CODE.get(code) ?? null;
}

/** The key name to store for a key press. Named keys such as "Enter" or "ArrowUp" pass through. */
export function captureKeyName(event: CapturedKeyEvent): string {
  const { key, code } = event;

  // An ASCII letter is the layout's own letter, so Dvorak and AZERTY keep their letters.
  if (/^[A-Za-z]$/.test(key)) return key;

  // The digit row, whatever Shift types on it.
  const digit = /^Digit([0-9])$/.exec(code);
  if (digit) return digit[1];

  // Hebrew letters on the two keys that type ASCII punctuation.
  if (HEBREW_PUNCTUATION_LETTERS.get(code) === key) {
    return keyNameByPosition(code) ?? key;
  }

  // A dead key, or a character that is not ASCII, is named by its position.
  const nonAscii = key.length === 1 && key.charCodeAt(0) > 127;
  if (key === "Dead" || nonAscii) {
    return keyNameByPosition(code) ?? key;
  }

  // With Shift held, the US symbol on a punctuation key stores the unshifted character.
  if (event.shiftKey && US_SHIFTED_BY_CODE.get(code) === key) {
    return PUNCTUATION_BY_CODE.get(code) ?? key;
  }

  // Everything else is the layout's own character, or a named key.
  return key;
}
