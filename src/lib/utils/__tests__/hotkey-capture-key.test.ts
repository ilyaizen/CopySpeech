import { describe, expect, it } from "vite-plus/test";
import { captureKeyName } from "../hotkey-capture-key";

describe("captureKeyName: the layout's own letters", () => {
  it("keeps the letter a Latin layout types", () => {
    expect(captureKeyName({ key: "a", code: "KeyA" })).toBe("a");
    expect(captureKeyName({ key: "o", code: "KeyS" })).toBe("o");
    expect(captureKeyName({ key: "q", code: "KeyA" })).toBe("q");
  });

  it("keeps Dvorak's letters on the keys where QWERTY has punctuation", () => {
    // Dvorak: the Q position types "'" and the S position types "o".
    expect(captureKeyName({ key: "'", code: "KeyQ" })).toBe("'");
    expect(captureKeyName({ key: "o", code: "KeyS" })).toBe("o");
  });

  it("keeps AZERTY's punctuation on the M position, where QWERTY has a letter", () => {
    expect(captureKeyName({ key: ",", code: "KeyM" })).toBe(",");
  });
});

describe("captureKeyName: the layout's own punctuation", () => {
  it("keeps Dvorak's minus-position key, which types [", () => {
    expect(captureKeyName({ key: "[", code: "Minus" })).toBe("[");
  });

  it("keeps a punctuation character the layout types", () => {
    expect(captureKeyName({ key: ".", code: "KeyV" })).toBe(".");
    expect(captureKeyName({ key: ";", code: "Semicolon" })).toBe(";");
  });
});

describe("captureKeyName: Hebrew and other non-ASCII layouts", () => {
  it("names a Hebrew letter by its key position", () => {
    expect(captureKeyName({ key: "ש", code: "KeyA" })).toBe("A");
    expect(captureKeyName({ key: "נ", code: "KeyN" })).toBe("N");
  });

  it("names the two Hebrew letters that sit on ASCII punctuation keys", () => {
    expect(captureKeyName({ key: "/", code: "KeyQ" })).toBe("Q");
    expect(captureKeyName({ key: "'", code: "KeyW" })).toBe("W");
  });

  it("names a non-ASCII punctuation character by its position", () => {
    expect(captureKeyName({ key: "ף", code: "Semicolon" })).toBe(";");
    expect(captureKeyName({ key: "ת", code: "Comma" })).toBe(",");
  });

  it("names a dead key by its position", () => {
    expect(captureKeyName({ key: "Dead", code: "KeyE" })).toBe("E");
    expect(captureKeyName({ key: "Dead", code: "Quote" })).toBe("'");
  });
});

describe("captureKeyName: digits and US shifted symbols", () => {
  it("names a shifted digit by its digit key, not the symbol it types", () => {
    expect(captureKeyName({ key: "!", code: "Digit1", shiftKey: true })).toBe("1");
    expect(captureKeyName({ key: "@", code: "Digit2", shiftKey: true })).toBe("2");
    expect(captureKeyName({ key: "0", code: "Digit0" })).toBe("0");
  });

  it("names the US shifted symbol of a punctuation key by the unshifted character", () => {
    expect(captureKeyName({ key: "<", code: "Comma", shiftKey: true })).toBe(",");
    expect(captureKeyName({ key: ">", code: "Period", shiftKey: true })).toBe(".");
    expect(captureKeyName({ key: "?", code: "Slash", shiftKey: true })).toBe("/");
    expect(captureKeyName({ key: ":", code: "Semicolon", shiftKey: true })).toBe(";");
    expect(captureKeyName({ key: '"', code: "Quote", shiftKey: true })).toBe("'");
    expect(captureKeyName({ key: "{", code: "BracketLeft", shiftKey: true })).toBe("[");
    expect(captureKeyName({ key: "}", code: "BracketRight", shiftKey: true })).toBe("]");
    expect(captureKeyName({ key: "|", code: "Backslash", shiftKey: true })).toBe("\\");
    expect(captureKeyName({ key: "_", code: "Minus", shiftKey: true })).toBe("-");
    expect(captureKeyName({ key: "+", code: "Equal", shiftKey: true })).toBe("=");
    expect(captureKeyName({ key: "~", code: "Backquote", shiftKey: true })).toBe("`");
  });
});

describe("captureKeyName: named keys", () => {
  it("passes named keys through unchanged", () => {
    expect(captureKeyName({ key: "ArrowUp", code: "ArrowUp" })).toBe("ArrowUp");
    expect(captureKeyName({ key: "Enter", code: "Enter" })).toBe("Enter");
    expect(captureKeyName({ key: "F12", code: "F12" })).toBe("F12");
    expect(captureKeyName({ key: " ", code: "Space" })).toBe(" ");
  });
});
