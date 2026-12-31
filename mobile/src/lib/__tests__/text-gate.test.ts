import { describe, expect, it } from "vitest";
import { EMPTY_MESSAGE, ENGLISH_ONLY_MESSAGE, gateText } from "../text-gate";

describe("gateText", () => {
  it("lets Latin text through", () => {
    expect(gateText("Hello there.")).toEqual({ ok: true });
    expect(gateText("café déjà vu")).toEqual({ ok: true });
    expect(gateText("Mixed text שלום")).toEqual({ ok: true });
  });

  it("refuses Hebrew with the English-only message", () => {
    const result = gateText("שלום עולם");
    expect(result).toEqual({ ok: false, reason: "non-latin", message: ENGLISH_ONLY_MESSAGE });
    expect(ENGLISH_ONLY_MESSAGE).toBe("Kale speaks English only.");
  });

  it("refuses other non-Latin scripts and punctuation-only text", () => {
    expect(gateText("مرحبا بالعالم")).toMatchObject({ ok: false, reason: "non-latin" });
    expect(gateText("Γεια σου")).toMatchObject({ ok: false, reason: "non-latin" });
    expect(gateText("こんにちは")).toMatchObject({ ok: false, reason: "non-latin" });
    expect(gateText("12345 ... !?")).toMatchObject({ ok: false, reason: "non-latin" });
  });

  it("treats empty or whitespace-only text as empty", () => {
    expect(gateText("")).toEqual({ ok: false, reason: "empty", message: EMPTY_MESSAGE });
    expect(gateText("  \n\t ")).toEqual({ ok: false, reason: "empty", message: EMPTY_MESSAGE });
  });
});
