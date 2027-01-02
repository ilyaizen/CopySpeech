// Live word captions for the reading screen. Kale returns no word timings, so
// the timing here is an estimate: each sentence's audio duration is shared across
// its words in proportion to their length. Positions come from the native player
// (content time), so the highlight follows pause, resume and speed.
//
// Words are runs of letters and digits (an apostrophe stays inside a word). Each
// synthesized sentence is matched to the raw display text token by token. A
// sentence whose normalized words match a run of raw words exactly gets per-word
// times. A sentence that Kale changed (numbers, abbreviations, terms) is not
// matched word by word: its time is spread over the raw words between the
// neighbouring exact matches, so the highlight never lands on a wrong word.

export interface CaptionChunk {
  /** Sentence sequence number, as the player reports it. */
  seq: number;
  /** The sentence as Kale normalized it (what was spoken). */
  text: string;
  durationMs: number;
}

/** Character offsets into the raw display text (end exclusive). */
export interface CaptionRange {
  start: number;
  end: number;
}

export interface CaptionWord extends CaptionRange {
  /** Estimated start and end within the sentence's audio, in ms. */
  startMs: number;
  endMs: number;
}

export type CaptionTrack = ReadonlyMap<number, readonly CaptionWord[]>;

export interface TextSegment {
  text: string;
  start: number;
  end: number;
  word: boolean;
}

interface WordToken {
  start: number;
  end: number;
  /** Lowercase letters and digits, apostrophes removed: the comparison key. */
  key: string;
  /** Letters and digits in the word, at least 1: the timing weight. */
  weight: number;
}

const WORD = /[\p{L}\p{N}]+(?:['’][\p{L}\p{N}]+)*/gu;
const APOSTROPHE = /['’]/g;

function tokenize(text: string): WordToken[] {
  const tokens: WordToken[] = [];
  for (const match of text.matchAll(WORD)) {
    const start = match.index ?? 0;
    const letters = match[0].replace(APOSTROPHE, "");
    tokens.push({
      start,
      end: start + match[0].length,
      key: letters.toLowerCase(),
      weight: Math.max(1, Array.from(letters).length)
    });
  }
  return tokens;
}

/** Splits text into alternating word and non-word runs. Joining the segments gives back the text. */
export function splitTextSegments(text: string): TextSegment[] {
  const segments: TextSegment[] = [];
  let cursor = 0;
  for (const token of tokenize(text)) {
    if (token.start > cursor) {
      segments.push({
        text: text.slice(cursor, token.start),
        start: cursor,
        end: token.start,
        word: false
      });
    }
    segments.push({
      text: text.slice(token.start, token.end),
      start: token.start,
      end: token.end,
      word: true
    });
    cursor = token.end;
  }
  if (cursor < text.length) {
    segments.push({ text: text.slice(cursor), start: cursor, end: text.length, word: false });
  }
  return segments;
}

/** Duration of a PCM chunk in ms, from its sample count and rate. */
export function chunkDurationMs(sampleCount: number, sampleRate: number): number {
  if (!(sampleRate > 0) || !(sampleCount > 0)) return 0;
  return (sampleCount / sampleRate) * 1000;
}

/** Shares `durationMs` across the tokens by weight; word edges are rounded to whole ms. */
function spreadWords(tokens: readonly WordToken[], durationMs: number): CaptionWord[] {
  if (tokens.length === 0) return [];
  const total = tokens.reduce((sum, token) => sum + token.weight, 0);
  const at = (cumulative: number) => Math.round((durationMs * cumulative) / total);
  const words: CaptionWord[] = [];
  let cumulative = 0;
  for (const token of tokens) {
    const startMs = at(cumulative);
    cumulative += token.weight;
    words.push({ start: token.start, end: token.end, startMs, endMs: at(cumulative) });
  }
  return words;
}

function findExact(
  raw: readonly WordToken[],
  tokens: readonly WordToken[],
  from: number
): number | null {
  for (let s = from; s + tokens.length <= raw.length; s++) {
    let same = true;
    for (let i = 0; i < tokens.length; i++) {
      if (raw[s + i].key !== tokens[i].key) {
        same = false;
        break;
      }
    }
    if (same) return s;
  }
  return null;
}

/**
 * Splits the raw tokens [lo, hi) among the unmatched sentences of one gap, in order.
 * Each sentence gets the share of the gap that its duration is of the gap's total duration.
 */
function splitGap(
  raw: readonly WordToken[],
  lo: number,
  hi: number,
  gap: ReadonlyArray<{ durationMs: number }>
): Array<{ from: number; to: number }> {
  const spans = gap.map(() => ({ from: lo, to: lo }));
  const totalWeight = raw.slice(lo, hi).reduce((sum, token) => sum + token.weight, 0);
  if (totalWeight === 0) return spans;
  const totalDuration = gap.reduce((sum, item) => sum + Math.max(0, item.durationMs), 0);
  let targetShare = 0;
  let acc = 0;
  let index = lo;
  gap.forEach((item, i) => {
    targetShare +=
      totalDuration > 0 ? Math.max(0, item.durationMs) / totalDuration : 1 / gap.length;
    const target = targetShare * totalWeight;
    spans[i].from = index;
    const last = i === gap.length - 1;
    while (index < hi && (last || acc + raw[index].weight / 2 < target)) {
      acc += raw[index].weight;
      index++;
    }
    spans[i].to = index;
  });
  return spans;
}

/**
 * Builds the word schedule for the reading. `rawText` is the text the screen shows; the
 * offsets in the result index into it. `chunks` must be in playback order.
 */
export function buildCaptionTrack(rawText: string, chunks: readonly CaptionChunk[]): CaptionTrack {
  const raw = tokenize(rawText);
  const chunkTokens = chunks.map((chunk) => tokenize(chunk.text));

  // Pass 1: a sentence whose normalized words equal a run of raw words, searched forward
  // from the end of the previous exact match, has its own word times.
  const exact: Array<number | null> = [];
  let cursor = 0;
  chunkTokens.forEach((tokens) => {
    if (tokens.length === 0) {
      exact.push(null);
      return;
    }
    const found = findExact(raw, tokens, cursor);
    exact.push(found);
    if (found !== null) cursor = found + tokens.length;
  });

  // Pass 2: the sentences between two exact matches share the raw words between them.
  const spans: Array<{ from: number; to: number } | null> = chunks.map(() => null);
  let lo = 0;
  let run: number[] = [];
  const flush = (hi: number) => {
    if (run.length > 0) {
      const gap = run.map((k) => ({ durationMs: chunks[k].durationMs }));
      splitGap(raw, lo, hi, gap).forEach((span, i) => {
        spans[run[i]] = span;
      });
    }
    run = [];
  };
  chunks.forEach((_chunk, k) => {
    const start = exact[k];
    if (start !== null) {
      flush(start);
      const end = start + chunkTokens[k].length;
      spans[k] = { from: start, to: end };
      lo = end;
    } else if (chunkTokens[k].length > 0) {
      run.push(k);
    }
  });
  flush(raw.length);

  const track = new Map<number, CaptionWord[]>();
  chunks.forEach((chunk, k) => {
    const span = spans[k];
    if (!span || span.from === span.to) return;
    track.set(chunk.seq, spreadWords(raw.slice(span.from, span.to), chunk.durationMs));
  });
  return track;
}

/** The word being spoken at `positionMs` into sentence `seq`, or null (unknown sentence, before the first word, or past the end). */
export function captionWordAt(
  track: CaptionTrack,
  seq: number,
  positionMs: number
): CaptionRange | null {
  const words = track.get(seq);
  if (!words || !Number.isFinite(positionMs) || positionMs < 0) return null;
  for (const word of words) {
    if (positionMs >= word.startMs && positionMs < word.endMs) {
      return { start: word.start, end: word.end };
    }
  }
  return null;
}
