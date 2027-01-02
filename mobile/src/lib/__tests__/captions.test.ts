import { describe, expect, it } from "vite-plus/test";
import {
  buildCaptionTrack,
  captionWordAt,
  chunkDurationMs,
  splitTextSegments,
  type CaptionChunk
} from "../captions";

/** The raw text slice a caption range covers, or null. */
function wordAt(raw: string, track: ReturnType<typeof buildCaptionTrack>, seq: number, ms: number) {
  const range = captionWordAt(track, seq, ms);
  return range ? raw.slice(range.start, range.end) : null;
}

describe("buildCaptionTrack", () => {
  it("maps plain multi-sentence text word by word", () => {
    const raw = "Hello there. How are you?";
    const track = buildCaptionTrack(raw, [
      { seq: 0, text: "Hello there.", durationMs: 1000 },
      { seq: 1, text: "How are you?", durationMs: 1000 }
    ]);
    const first = track.get(0)!;
    expect(first.map((w) => raw.slice(w.start, w.end))).toEqual(["Hello", "there"]);
    const second = track.get(1)!;
    expect(second.map((w) => raw.slice(w.start, w.end))).toEqual(["How", "are", "you"]);
  });

  it("ignores punctuation, quotes, whitespace and newlines", () => {
    const raw = "  \"Hi,\" she said —\n\n'ok'!  ";
    const track = buildCaptionTrack(raw, [{ seq: 0, text: "Hi, she said. ok!", durationMs: 800 }]);
    expect(track.get(0)!.map((w) => raw.slice(w.start, w.end))).toEqual([
      "Hi",
      "she",
      "said",
      "ok"
    ]);
  });

  it("keeps apostrophes inside a word and matches curly apostrophes", () => {
    const raw = "Don’t stop, it’s fine.";
    const track = buildCaptionTrack(raw, [
      { seq: 0, text: "Don't stop, it's fine.", durationMs: 900 }
    ]);
    expect(track.get(0)!.map((w) => raw.slice(w.start, w.end))).toEqual([
      "Don’t",
      "stop",
      "it’s",
      "fine"
    ]);
  });

  it("matches case-insensitively", () => {
    const raw = "ALPHA beta";
    const track = buildCaptionTrack(raw, [{ seq: 0, text: "alpha Beta", durationMs: 400 }]);
    expect(track.get(0)!.map((w) => raw.slice(w.start, w.end))).toEqual(["ALPHA", "beta"]);
  });

  it("falls back to the raw span for a normalized number and never highlights a wrong word", () => {
    const raw = "It was 1995. Then rain.";
    const track = buildCaptionTrack(raw, [
      { seq: 0, text: "It was nineteen ninety-five.", durationMs: 1200 },
      { seq: 1, text: "Then rain.", durationMs: 600 }
    ]);
    // The first sentence has no exact match: its time covers the raw words before "Then".
    const words = track.get(0)!.map((w) => raw.slice(w.start, w.end));
    expect(words).toEqual(["It", "was", "1995"]);
    // The next sentence is still mapped exactly.
    expect(track.get(1)!.map((w) => raw.slice(w.start, w.end))).toEqual(["Then", "rain"]);
    expect(wordAt(raw, track, 1, 0)).toBe("Then");
  });

  it("gives no highlight for a sentence that cannot be anchored", () => {
    const raw = "Only this.";
    const track = buildCaptionTrack(raw, [
      { seq: 0, text: "Only this.", durationMs: 500 },
      { seq: 1, text: "Entirely different words.", durationMs: 500 }
    ]);
    // Sentence 1 sits after the raw text ends: no raw words remain for it.
    expect(track.has(1)).toBe(false);
    expect(wordAt(raw, track, 1, 100)).toBeNull();
  });

  it("splits a gap of unmatched sentences by their durations", () => {
    const raw = "Ok 2024 2025 yes.";
    const track = buildCaptionTrack(raw, [
      { seq: 0, text: "Ok twenty twenty-four.", durationMs: 1000 },
      { seq: 1, text: "Twenty twenty-five.", durationMs: 1000 },
      { seq: 2, text: "Yes.", durationMs: 500 }
    ]);
    // Exact match for "Yes" anchors the gap before it; both unmatched sentences share raw words "Ok 2024 2025".
    expect(wordAt(raw, track, 2, 100)).toBe("yes");
    const covered = [0, 1].flatMap((seq) =>
      (track.get(seq) ?? []).map((w) => raw.slice(w.start, w.end))
    );
    expect(covered.every((word) => ["Ok", "2024", "2025"].includes(word))).toBe(true);
  });

  it("returns an empty track for empty text", () => {
    const track = buildCaptionTrack("", [{ seq: 0, text: "", durationMs: 100 }]);
    expect(track.size).toBe(0);
    expect(captionWordAt(track, 0, 10)).toBeNull();
  });

  it("returns an empty track when there are no chunks", () => {
    expect(buildCaptionTrack("Hello there.", []).size).toBe(0);
  });
});

describe("word timing", () => {
  it("shares the sentence duration across words by letter count", () => {
    const raw = "a bbb cc";
    // Weights 1, 3, 2 (6 in all) over 600 ms: 100 ms per weight unit.
    const track = buildCaptionTrack(raw, [{ seq: 0, text: "a bbb cc", durationMs: 600 }]);
    const words = track.get(0)!;
    expect(words.map((w) => [w.startMs, w.endMs])).toEqual([
      [0, 100],
      [100, 400],
      [400, 600]
    ]);
  });

  it("counts letters and digits only, with a minimum weight of 1", () => {
    const raw = "don't 1995 ?";
    const track = buildCaptionTrack(raw, [{ seq: 0, text: "dont 1995", durationMs: 800 }]);
    // "don't" weighs 4, "1995" weighs 4: each gets half.
    expect(track.get(0)!.map((w) => [w.startMs, w.endMs])).toEqual([
      [0, 400],
      [400, 800]
    ]);
  });

  it("covers the whole sentence duration with no gaps or overlaps", () => {
    const raw = "One two three four five.";
    const track = buildCaptionTrack(raw, [{ seq: 0, text: raw, durationMs: 1234 }]);
    const words = track.get(0)!;
    expect(words[0].startMs).toBe(0);
    expect(words[words.length - 1].endMs).toBe(1234);
    for (let i = 1; i < words.length; i++) {
      expect(words[i].startMs).toBe(words[i - 1].endMs);
    }
  });
});

describe("captionWordAt", () => {
  const raw = "Hello there. How are you?";
  const track = buildCaptionTrack(raw, [
    { seq: 0, text: "Hello there.", durationMs: 1000 },
    { seq: 1, text: "How are you?", durationMs: 1000 }
  ]);
  // "Hello" is 5 and "there" is 5: 0-500 and 500-1000.

  it("returns the word at the start of the sentence", () => {
    expect(wordAt(raw, track, 0, 0)).toBe("Hello");
  });

  it("switches at a word edge: a word includes its start and excludes its end", () => {
    expect(wordAt(raw, track, 0, 499)).toBe("Hello");
    expect(wordAt(raw, track, 0, 500)).toBe("there");
    expect(wordAt(raw, track, 0, 999)).toBe("there");
  });

  it("returns null past the end of the sentence", () => {
    expect(wordAt(raw, track, 0, 1000)).toBeNull();
    expect(wordAt(raw, track, 0, 5000)).toBeNull();
  });

  it("returns null for an unknown sentence and for invalid positions", () => {
    expect(captionWordAt(track, 7, 100)).toBeNull();
    expect(captionWordAt(track, 0, -1)).toBeNull();
    expect(captionWordAt(track, 0, Number.NaN)).toBeNull();
  });

  it("returns the next sentence's words after its own start", () => {
    expect(wordAt(raw, track, 1, 0)).toBe("How");
    expect(wordAt(raw, track, 1, 400)).toBe("are");
  });
});

describe("chunkDurationMs", () => {
  it("converts a sample count to milliseconds", () => {
    expect(chunkDurationMs(24000, 24000)).toBe(1000);
    expect(chunkDurationMs(12000, 24000)).toBe(500);
  });

  it("is zero for empty audio or an invalid rate", () => {
    expect(chunkDurationMs(0, 24000)).toBe(0);
    expect(chunkDurationMs(100, 0)).toBe(0);
  });
});

describe("splitTextSegments", () => {
  it("covers the whole text and marks only the words", () => {
    const text = "Hi,\n  there—ok.";
    const segments = splitTextSegments(text);
    expect(segments.map((s) => s.text).join("")).toBe(text);
    expect(segments.filter((s) => s.word).map((s) => s.text)).toEqual(["Hi", "there", "ok"]);
    for (const segment of segments) {
      expect(text.slice(segment.start, segment.end)).toBe(segment.text);
    }
  });

  it("returns no segments for empty text", () => {
    expect(splitTextSegments("")).toEqual([]);
  });
});

describe("caption chunks in a track", () => {
  it("uses the chunk seq, not the array index, as the key", () => {
    const raw = "Alpha beta.";
    const chunks: CaptionChunk[] = [{ seq: 5, text: "Alpha beta.", durationMs: 400 }];
    const track = buildCaptionTrack(raw, chunks);
    expect(track.has(0)).toBe(false);
    expect(wordAt(raw, track, 5, 0)).toBe("Alpha");
  });
});
