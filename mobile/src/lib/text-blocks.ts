/**
 * Splits long text into bounded blocks so the synthesizer can yield to the
 * event loop between them. Normalizing one huge string in a single call froze
 * the WebView (32,000 digits took about 106 s).
 *
 * Each cut prefers a paragraph break, then a sentence end, then a whitespace
 * boundary, so no word is split unless one token is longer than the bound. A
 * token longer than the bound (such as a long digit run) is cut at the bound.
 * The blocks always concatenate back to the input, so no text is lost.
 */
export const MAX_BLOCK_CHARS = 1000;

const SENTENCE_END = /[.!?…]/;
const CLOSING = /["'”’)\]]/;

export function splitTextBlocks(text: string, maxLength: number = MAX_BLOCK_CHARS): string[] {
  if (!Number.isInteger(maxLength) || maxLength < 2) {
    throw new RangeError("maxLength must be an integer of at least 2");
  }
  const blocks: string[] = [];
  let start = 0;
  while (text.length - start > maxLength) {
    const cut = findCut(text, start, start + maxLength);
    blocks.push(text.slice(start, cut));
    start = cut;
  }
  if (start < text.length) blocks.push(text.slice(start));
  return blocks;
}

/** Returns the end of the block that starts at `start`; never more than `limit`, always more than `start`. */
function findCut(text: string, start: number, limit: number): number {
  // Paragraph and sentence cuts must leave at least half of the window, so blocks are not tiny.
  const minimum = start + Math.floor((limit - start) / 2);

  for (let q = limit; q > minimum; q--) {
    if (text[q - 1] === "\n") return q;
  }
  for (let q = limit; q > minimum; q--) {
    if (isWordStart(text, q) && endsSentence(text, start, q)) return q;
  }
  for (let q = limit; q > start; q--) {
    if (isWordStart(text, q)) return q;
  }
  return avoidSplittingSurrogatePair(text, start, limit);
}

/** A cut at q falls between whitespace (before q) and a non-space character (at q). */
function isWordStart(text: string, q: number): boolean {
  return isSpace(text[q - 1]) && !isSpace(text[q]);
}

/** The whitespace run before q follows a sentence end, optionally with closing quotes or brackets. */
function endsSentence(text: string, start: number, q: number): boolean {
  let i = q - 1;
  while (i > start && isSpace(text[i])) i--;
  while (i > start && CLOSING.test(text[i])) i--;
  return SENTENCE_END.test(text[i]);
}

function avoidSplittingSurrogatePair(text: string, start: number, cut: number): number {
  const previous = text.charCodeAt(cut - 1);
  if (previous >= 0xd800 && previous <= 0xdbff) {
    return cut - 1 > start ? cut - 1 : cut + 1;
  }
  return cut;
}

function isSpace(char: string | undefined): boolean {
  return char !== undefined && /\s/.test(char);
}
