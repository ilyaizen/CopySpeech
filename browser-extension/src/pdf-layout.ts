/** One positioned run of text, as pdf.js getTextContent() reports it. */
export interface PdfTextItem {
  str: string;
  x: number; // transform[4], PDF user space, origin bottom-left
  y: number; // transform[5], baseline
  width: number; // item width in user space
  size: number; // font size: Math.hypot(transform[2], transform[3])
  hasEOL: boolean;
}

export interface PdfPage {
  width: number;
  height: number;
  items: PdfTextItem[];
}

export type PdfBlock =
  | { kind: "heading"; level: 1 | 2 | 3; text: string }
  | { kind: "paragraph"; text: string }
  | { kind: "item"; text: string };

const EPS = 1e-6; // float slack for size and x comparisons
const HEADING_RATIO = 1.15;
const HEADING_MAX_CHARS = 120;
const TERMINAL = /[.!?:"”’)]$/;
const BULLET = /^[•◦▪‣●\-–*] /; // bullet glyphs are dropped from the text
const MARKER = /^\(?\d{1,3}[.)]\s|^\(?[a-z][.)]\s/i; // numbers and letters stay
const PAGE_NUMBER = [/^\d+$/, /^page \d+( of \d+)?$/i, /^[-–] ?\d+ ?[-–]$/];

/** A line in page order. */
interface Line {
  text: string;
  page: number;
  y: number;
  x: number; // x of the first item
  size: number; // see pageLines: dominant size, rounded to 0.5
  band: "top" | "bottom" | null; // top or bottom 8% of the page
}

/** A line under construction. Items join into it until it breaks. */
interface Building {
  text: string;
  x: number;
  y: number;
  end: number; // x where the last item ends
  maxSize: number;
  weights: Map<number, number>; // rounded size -> characters
}

/** A block under construction, with its first and last source lines. */
interface Open {
  block: PdfBlock;
  first: Line;
  last: Line;
}

/**
 * Turn pdf.js text items into readable blocks: headings, paragraphs and list
 * items. Items keep pdf.js order, which is the reading order. Running headers
 * and page numbers are dropped. Returns [] for a PDF with no text.
 */
export function layoutPdf(pages: PdfPage[]): PdfBlock[] {
  const lines = dropFurniture(
    pages.flatMap((page, index) => pageLines(page, index)),
    pages.length
  );
  if (lines.length === 0) return [];
  const body = bodySize(lines);
  const isHeading = (line: Line) =>
    line.size >= HEADING_RATIO * body - EPS && line.text.length <= HEADING_MAX_CHARS;
  const headingSizes = [...new Set(lines.filter(isHeading).map((line) => line.size))].sort(
    (a, b) => b - a
  );
  const level = (size: number): 1 | 2 | 3 => {
    const rank = headingSizes.indexOf(size);
    return rank === 0 ? 1 : rank === 1 ? 2 : 3;
  };
  const gap = medianGap(
    lines.filter((line) => !isHeading(line)),
    body
  );

  const out: PdfBlock[] = [];
  let open: Open | undefined;
  for (const line of lines) {
    if (isHeading(line)) {
      if (
        open?.block.kind === "heading" &&
        open.last.size === line.size &&
        open.last.page === line.page
      ) {
        open.block.text += ` ${line.text}`;
        open.last = line;
      } else {
        open = {
          block: { kind: "heading", level: level(line.size), text: line.text },
          first: line,
          last: line
        };
        out.push(open.block);
      }
      continue;
    }

    // A bullet glyph is dropped. Numbers and letters stay in the text.
    const bullet = BULLET.test(line.text);
    const isItem = bullet || MARKER.test(line.text);
    const text = bullet ? line.text.replace(BULLET, "") : line.text;
    // Items take only indented continuation lines. Paragraphs take any
    // line that does not break.
    if (
      open &&
      open.block.kind !== "heading" &&
      !isItem &&
      !breaksParagraph(open.last, line, body, gap) &&
      (open.block.kind === "paragraph" || line.x >= open.first.x - EPS)
    ) {
      open.block.text = joinLines(open.block.text, text);
      open.last = line;
      continue;
    }
    open = {
      block: isItem ? { kind: "item", text } : { kind: "paragraph", text },
      first: line,
      last: line
    };
    out.push(open.block);
  }
  return out;
}

/** Fold ligatures, drop soft hyphens and collapse whitespace in one item. */
function cleanItem(str: string): string {
  return str
    .replace(/[\uFB00-\uFB06]/g, (c) => c.normalize("NFKC"))
    .replace(/\u00AD/g, "")
    .replace(/\s+/g, " ");
}

/** Round a font size to the nearest 0.5. */
const half = (size: number) => Math.round(size * 2) / 2;

/** The key with the most weight. Ties go to the larger key. */
function dominant(weights: Map<number, number>): number {
  let best = 0;
  let bestWeight = -1;
  for (const [key, weight] of weights) {
    if (weight > bestWeight || (weight === bestWeight && key > best)) {
      best = key;
      bestWeight = weight;
    }
  }
  return best;
}

function pageBand(y: number, height: number): Line["band"] {
  if (y > height * 0.92) return "top";
  if (y < height * 0.08) return "bottom";
  return null;
}

/**
 * Group one page's items into lines, in item order. A line breaks after an
 * item with hasEOL, or when the baseline moves by more than half a font size.
 * A line's size is the font size with the most characters, rounded to 0.5.
 */
function pageLines(page: PdfPage, index: number): Line[] {
  const builds: Building[] = [];
  let cur: Building | undefined;
  let breakNext = false;
  for (const item of page.items) {
    const text = cleanItem(item.str);
    // An empty item still ends a line when it carries hasEOL.
    if (text === "") {
      breakNext ||= item.hasEOL;
      continue;
    }
    const jump =
      cur !== undefined && Math.abs(item.y - cur.y) > 0.5 * Math.max(item.size, cur.maxSize);
    if (cur && !breakNext && !jump) {
      // A space goes between items only across a real gap, and only once.
      if (item.x - cur.end > 0.15 * item.size && !/\s$/.test(cur.text) && !/^\s/.test(text))
        cur.text += " ";
    } else {
      cur = { text: "", x: item.x, y: item.y, end: item.x, maxSize: 0, weights: new Map() };
      builds.push(cur);
    }
    cur.text += text;
    cur.end = item.x + item.width;
    cur.maxSize = Math.max(cur.maxSize, item.size);
    const size = half(item.size);
    cur.weights.set(size, (cur.weights.get(size) ?? 0) + text.length);
    breakNext = item.hasEOL;
  }
  return builds.flatMap((build) => {
    const text = build.text.trim();
    if (text === "") return [];
    return [
      {
        text,
        page: index,
        y: build.y,
        x: build.x,
        size: dominant(build.weights),
        band: pageBand(build.y, page.height)
      }
    ];
  });
}

/**
 * Drop lines in the top or bottom 8% band that repeat on half the pages
 * (only when there are 3 or more pages). Also drop bare page numbers.
 */
function dropFurniture(lines: Line[], pageCount: number): Line[] {
  const pagesByKey = new Map<string, Set<number>>();
  for (const line of lines) {
    const key = furnitureKey(line);
    if (key !== null)
      pagesByKey.set(key, (pagesByKey.get(key) ?? new Set<number>()).add(line.page));
  }
  return lines.filter((line) => {
    const key = furnitureKey(line);
    if (key === null) return true;
    if (PAGE_NUMBER.some((pattern) => pattern.test(line.text))) return false;
    const onPages = pagesByKey.get(key)?.size ?? 0;
    return !(pageCount >= 3 && onPages >= 0.5 * pageCount);
  });
}

/** Band plus text with every digit run replaced by '#'. */
function furnitureKey(line: Line): string | null {
  if (line.band === null) return null;
  return `${line.band}|${line.text.toLowerCase().replace(/\d+/g, "#")}`;
}

/** The most common line size, counted by characters. */
function bodySize(lines: Line[]): number {
  const weights = new Map<number, number>();
  for (const line of lines)
    weights.set(line.size, (weights.get(line.size) ?? 0) + line.text.length);
  return dominant(weights);
}

/**
 * Median of the gaps between consecutive body lines on one page. Only gaps
 * from 0 up to 3 body sizes count. Returns undefined when none exist.
 */
function medianGap(body: Line[], size: number): number | undefined {
  const gaps: number[] = [];
  let prev: Line | undefined;
  for (const line of body) {
    if (prev && prev.page === line.page) {
      const gap = prev.y - line.y;
      if (gap > 0 && gap < 3 * size) gaps.push(gap);
    }
    prev = line;
  }
  if (gaps.length === 0) return undefined;
  gaps.sort((a, b) => a - b);
  const mid = gaps.length >> 1;
  // SAFETY: mid is in range because gaps is not empty.
  const upper = gaps[mid]!;
  return gaps.length % 2 ? upper : (gaps[mid - 1]! + upper) / 2;
}

/** True when line b starts a new paragraph after line a. */
function breaksParagraph(a: Line, b: Line, body: number, gap: number | undefined): boolean {
  const ends = TERMINAL.test(a.text);
  const samePage = a.page === b.page;
  return (
    // Large vertical gap.
    (samePage && gap !== undefined && a.y - b.y > 1.6 * gap) ||
    // Column jump: the text moved back up the page.
    (samePage && b.y > a.y && ends) ||
    // New page after a finished sentence.
    (!samePage && ends) ||
    // First-line indent after a finished sentence.
    (b.x > a.x + 1.5 * body && ends)
  );
}

/** Join two wrapped lines. A hyphen joins a word split across lines. */
function joinLines(a: string, b: string): string {
  return /\p{L}-$/u.test(a) && /^\p{Ll}/u.test(b) ? a.slice(0, -1) + b : `${a} ${b}`;
}

/**
 * Read the page number from a PDF URL fragment, such as "#page=5" or
 * "#zoom=1&page=5". Returns null when the page key is missing or is not a
 * positive whole number.
 */
export function pageFromHash(hash: string): number | null {
  const value = new URLSearchParams(hash.slice(1)).get("page");
  if (value === null || !/^[1-9]\d*$/.test(value)) return null;
  const page = Number(value);
  return Number.isSafeInteger(page) ? page : null;
}

/**
 * Find where a chunk starting at block `from` should end. Blocks join with one
 * "\n", so a chunk of blocks [from, end) has length
 * sum(lengths) + (end - from - 1). Returns the largest end whose chunk length
 * is at most `cap`. Returns `from` when block `from` alone is over `cap`, or
 * when `from` is past the last block.
 */
export function chunkEnd(lengths: readonly number[], from: number, cap: number): number {
  let end = from;
  let length = -1; // the first block has no separator before it
  for (const block of lengths.slice(from)) {
    length += block + 1; // each block adds its text and one separator
    if (length > cap) break;
    end++;
  }
  return end;
}
