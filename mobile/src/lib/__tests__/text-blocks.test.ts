import { describe, expect, it } from "vite-plus/test";
import { MAX_BLOCK_CHARS, splitTextBlocks } from "../text-blocks";

function expectLosslessAndBounded(text: string, blocks: string[], max: number) {
  expect(blocks.join("")).toBe(text);
  for (const block of blocks) expect(block.length).toBeLessThanOrEqual(max);
}

describe("splitTextBlocks", () => {
  it("returns short text as one block and nothing for empty text", () => {
    expect(splitTextBlocks("Hello there.")).toEqual(["Hello there."]);
    expect(splitTextBlocks("")).toEqual([]);
  });

  it("bounds a 32,000-digit selection without losing a digit", () => {
    const text = "1".repeat(32000);
    const blocks = splitTextBlocks(text);
    expectLosslessAndBounded(text, blocks, MAX_BLOCK_CHARS);
    expect(blocks.length).toBe(Math.ceil(32000 / MAX_BLOCK_CHARS));
  });

  it("prefers paragraph breaks, then sentence ends", () => {
    const paragraphA = "A".repeat(60) + ".\n";
    const paragraphB = "B".repeat(60) + ". " + "C".repeat(60) + ". ";
    const text = paragraphA + "\n" + paragraphB + "D".repeat(60);
    const blocks = splitTextBlocks(text, 100);
    expectLosslessAndBounded(text, blocks, 100);
    expect(blocks[0].endsWith("\n")).toBe(true);
    expect(blocks[0]).toBe(paragraphA + "\n");
  });

  it("never splits a word of ordinary prose", () => {
    const words = Array.from({ length: 800 }, (_, i) => `word${i}`);
    const text = words.join(" ");
    const blocks = splitTextBlocks(text, 200);
    expectLosslessAndBounded(text, blocks, 200);
    for (let i = 0; i < blocks.length - 1; i++) {
      expect(/\s$/.test(blocks[i]) || /^\s/.test(blocks[i + 1])).toBe(true);
    }
  });

  it("cuts a single token longer than the bound at the bound", () => {
    const text = "x".repeat(2500);
    const blocks = splitTextBlocks(text, 1000);
    expect(blocks.map((b) => b.length)).toEqual([1000, 1000, 500]);
  });

  it("does not split an emoji surrogate pair", () => {
    const text = "😀".repeat(50);
    const blocks = splitTextBlocks(text, 11);
    expectLosslessAndBounded(text, blocks, 11);
    for (const block of blocks) expect(block).toMatch(/^(😀)+$/u);
  });

  it("rejects a bound too small to make progress", () => {
    expect(() => splitTextBlocks("abc", 1)).toThrow(RangeError);
  });
});
