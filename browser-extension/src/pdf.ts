import * as pdfjs from "pdfjs-dist/build/pdf.mjs";
import * as pdfjsWorker from "pdfjs-dist/build/pdf.worker.mjs";
import {
  chunkEnd,
  layoutPdf,
  pageFromHash,
  type PdfBlock,
  type PdfPage,
  type PdfTextItem
} from "./pdf-layout";
import { parsePdfBytesReply } from "./protocol";

/** The range to read, and whether text follows it. */
type PdfReaderResult = { range: Range; more: boolean } | { error: string };
/**
 * The one global this bundle sets. content.ts calls it on a PDF tab. `next`
 * reads the chunk after the last one this hook returned.
 */
export type PdfReaderHook = (doc: Document, next: boolean) => Promise<PdfReaderResult>;

const OVERLAY = "data-copyspeech-pdf";
// Below the caption glide mark (2147483646) and the playback box (2147483647).
const OVERLAY_Z_INDEX = 2147483645;
// The native app reads at most 65,536 UTF-16 units per reading.
const CHUNK_CAP = 65536;
// A batch takes at least this many pages, so layout sees some context.
const BATCH_MIN_PAGES = 3;
const STYLE = `
[${OVERLAY}] { position: fixed; inset: 0; z-index: ${OVERLAY_Z_INDEX}; overflow: auto; background: #fbfaf7; color: #1d1d1f; font: 1.125rem/1.6 Georgia, "Times New Roman", serif; }
@media (prefers-color-scheme: dark) { [${OVERLAY}] { background: #1c1c1e; color: #e5e5e7; } }
[${OVERLAY}] article { box-sizing: border-box; max-width: 70ch; margin: 0 auto; padding: 4rem 1.5rem 6rem; }
[${OVERLAY}] article * { scroll-margin-top: 4.5rem; }
[${OVERLAY}] h1, [${OVERLAY}] h2, [${OVERLAY}] h3 { font-family: system-ui, sans-serif; line-height: 1.25; }
[${OVERLAY}] ul { padding-left: 1.5em; }
[${OVERLAY}] form { position: sticky; top: 0; box-sizing: border-box; display: flex; flex-wrap: wrap; align-items: center; gap: 0.5rem; padding: 0.75rem 7rem 0.75rem 1.5rem; background: inherit; font: 0.875rem/1.4 system-ui, sans-serif; }
[${OVERLAY}] input { width: 5.5rem; font: inherit; padding: 0.25rem 0.5rem; border: 1px solid currentColor; border-radius: 6px; background: transparent; color: inherit; }
[${OVERLAY}] button { font: inherit; font-size: 0.875rem; padding: 0.25rem 0.75rem; border: 1px solid currentColor; border-radius: 6px; background: transparent; color: inherit; cursor: pointer; }
[${OVERLAY}] > button { position: fixed; top: 0.75rem; right: 0.75rem; z-index: 1; }
[${OVERLAY}] button:focus-visible, [${OVERLAY}] input:focus-visible { outline: 2px solid #1672de; outline-offset: 2px; }
`;

/** The open reader: one pdf.js document, the mounted overlay and the blocks read so far. */
interface Reader {
  doc: Document;
  overlay: HTMLElement;
  input: HTMLInputElement;
  article: HTMLElement;
  source: pdfjs.PDFDocumentProxy;
  task: pdfjs.PDFDocumentLoadingTask;
  numPages: number;
  startPage: number;
  // The first page not yet extracted.
  nextPage: number;
  // Rendered blocks in reading order, with their text lengths.
  elements: HTMLElement[];
  lengths: number[];
  // Index of the first block of the last chunk, and the index after its last block.
  cursor: number;
  chunkEnd: number;
}

let reader: Reader | null = null;
// Hook calls run one at a time: a call waits for the one before it.
let queue: Promise<void> = Promise.resolve();

/** The PDF's bytes. A file: tab goes through the worker because content scripts cannot fetch file: URLs. */
async function pdfBytes(doc: Document): Promise<Uint8Array> {
  if (doc.location.protocol === "file:") {
    const data = parsePdfBytesReply(await chrome.runtime.sendMessage({ type: "pdf-bytes" }));
    if (data === null) throw new Error("The worker did not return the PDF.");
    return Uint8Array.from(atob(data), (c) => c.charCodeAt(0));
  }
  const response = await fetch(doc.location.href);
  if (!response.ok) throw new Error(`PDF fetch failed with ${response.status}.`);
  return new Uint8Array(await response.arrayBuffer());
}

/** One page's text items, in the shape layoutPdf reads, and the summed length of their strings. */
async function extractPage(
  source: pdfjs.PDFDocumentProxy,
  number: number
): Promise<{ page: PdfPage; raw: number }> {
  const proxy = await source.getPage(number);
  const { width, height } = proxy.getViewport({ scale: 1 });
  const content = await proxy.getTextContent();
  const items: PdfTextItem[] = [];
  let raw = 0;
  for (const item of content.items) {
    // Marked-content markers have no str and carry no text.
    if (!("str" in item)) continue;
    raw += item.str.length;
    // transform is [a, b, c, d, e, f]: e and f place the baseline, c and d give the size.
    const [, , c = 0, d = 0, e = 0, f = 0] = item.transform;
    items.push({
      str: item.str,
      x: e,
      y: f,
      width: item.width,
      size: Math.hypot(c, d),
      hasEOL: item.hasEOL
    });
  }
  return { page: { width, height, items }, raw };
}

/**
 * Extract pages from `from` until the batch holds CHUNK_CAP raw text and
 * BATCH_MIN_PAGES pages, or until no pages remain.
 */
async function extractBatch(
  source: pdfjs.PDFDocumentProxy,
  from: number
): Promise<{ pages: PdfPage[]; next: number }> {
  const pages: PdfPage[] = [];
  let raw = 0;
  let number = from;
  while (number <= source.numPages && (pages.length < BATCH_MIN_PAGES || raw < CHUNK_CAP)) {
    const extracted = await extractPage(source, number);
    pages.push(extracted.page);
    raw += extracted.raw;
    number++;
  }
  return { pages, next: number };
}

/** Append one batch's blocks to the article. Text is set with textContent: PDF text is untrusted. */
function appendBlocks(r: Reader, blocks: PdfBlock[]) {
  const record = (element: HTMLElement, text: string) => {
    r.elements.push(element);
    r.lengths.push(text.length);
  };
  let list: HTMLUListElement | null = null;
  for (const block of blocks) {
    if (block.kind === "item") {
      // Consecutive list items share one <ul>.
      if (list === null) {
        list = r.doc.createElement("ul");
        r.article.append(list);
      }
      const li = r.doc.createElement("li");
      li.textContent = block.text;
      list.append(li);
      record(li, block.text);
      continue;
    }
    list = null;
    const element = r.doc.createElement(block.kind === "heading" ? `h${block.level}` : "p");
    element.textContent = block.text;
    r.article.append(element);
    record(element, block.text);
  }
}

/** Extract batches until the article has a block at `index`, or no pages remain. */
async function ensureBlocks(r: Reader, index: number) {
  while (reader === r && r.elements.length <= index && r.nextPage <= r.numPages) {
    const { pages, next } = await extractBatch(r.source, r.nextPage);
    r.nextPage = next;
    appendBlocks(r, layoutPdf(pages));
  }
}

function clampPage(page: number, numPages: number): number {
  return Math.min(Math.max(page, 1), numPages);
}

/** The page the field holds, clamped to the document. Anything but a whole number gives the fallback. */
function fieldPage(r: Reader, fallback: number): number {
  const value = r.input.valueAsNumber;
  return Number.isInteger(value) ? clampPage(value, r.numPages) : fallback;
}

function onKey(event: KeyboardEvent) {
  if (event.key === "Escape") closeReader();
}

/** Remove the overlay and destroy the pdf.js document. */
function closeReader() {
  const current = reader;
  if (current === null) return;
  reader = null;
  current.doc.removeEventListener("keydown", onKey, true);
  current.overlay.remove();
  void current.task.destroy();
}

/**
 * Render the overlay: a start-page form, the article and a Close button.
 * Read submits the form to the worker, which asks for the reader again.
 */
function mount(
  doc: Document,
  source: pdfjs.PDFDocumentProxy,
  task: pdfjs.PDFDocumentLoadingTask,
  startPage: number
): Reader {
  const overlay = doc.createElement("div");
  overlay.setAttribute(OVERLAY, "");
  overlay.setAttribute("role", "dialog");
  overlay.setAttribute("aria-label", "PDF reader view");
  const style = doc.createElement("style");
  style.textContent = STYLE;
  const close = doc.createElement("button");
  close.type = "button";
  close.setAttribute("aria-label", "Close reader view");
  close.textContent = "Close";
  close.addEventListener("click", closeReader);

  const input = doc.createElement("input");
  input.type = "number";
  input.min = "1";
  input.max = String(source.numPages);
  input.required = true;
  input.value = String(startPage);
  const label = doc.createElement("label");
  label.append("Start at page ", input);
  const total = doc.createElement("span");
  total.textContent = `of ${source.numPages}`;
  const read = doc.createElement("button");
  read.type = "submit";
  read.textContent = "Read";
  const form = doc.createElement("form");
  form.append(label, total, read);
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    void chrome.runtime.sendMessage({ type: "read-pdf", next: false }).catch(() => {});
  });

  const article = doc.createElement("article");
  overlay.append(style, close, form, article);
  doc.body.append(overlay);
  doc.addEventListener("keydown", onKey, true);
  // A dialog takes focus, so Escape and Read reach it; the viewer keeps focus otherwise.
  input.focus();
  return {
    doc,
    overlay,
    input,
    article,
    source,
    task,
    numPages: source.numPages,
    startPage,
    nextPage: startPage,
    elements: [],
    lengths: [],
    cursor: 0,
    chunkEnd: 0
  };
}

/** Load the PDF and mount the overlay at the start page from the URL, or page 1. */
async function openOverlay(doc: Document): Promise<Reader> {
  const task = pdfjs.getDocument({ data: await pdfBytes(doc) });
  let source: pdfjs.PDFDocumentProxy;
  try {
    source = await task.promise;
  } catch (error) {
    void task.destroy();
    throw error;
  }
  const startPage = clampPage(pageFromHash(doc.location.hash) ?? 1, source.numPages);
  const opened = mount(doc, source, task, startPage);
  reader = opened;
  return opened;
}

/** Empty the article and read again from `page`. The pdf.js document stays open. */
function restart(r: Reader, page: number) {
  r.article.replaceChildren();
  r.elements = [];
  r.lengths = [];
  r.startPage = page;
  r.nextPage = page;
  r.cursor = 0;
  r.chunkEnd = 0;
  r.overlay.scrollTop = 0;
}

async function readFrom(doc: Document, next: boolean, wasOpen: boolean): Promise<PdfReaderResult> {
  let current = reader;
  if (next) {
    if (current === null) return { error: "The PDF reader view is closed." };
    current.cursor = current.chunkEnd;
  } else if (current !== null) {
    const page = fieldPage(current, current.startPage);
    if (page === current.startPage) current.cursor = 0;
    else restart(current, page);
  } else {
    current = await openOverlay(doc);
  }
  await ensureBlocks(current, current.cursor);
  if (reader !== current) return { error: "The PDF reader view is closed." };

  const { elements, lengths, cursor, startPage } = current;
  if (elements.length === 0) {
    // A first open with no text closes again. An open overlay stays, so the user can change the page.
    if (!wasOpen && startPage === 1) closeReader();
    return {
      error:
        startPage === 1
          ? "This PDF has no selectable text."
          : `No selectable text from page ${startPage} onward.`
    };
  }
  const first = elements[cursor];
  if (first === undefined) return { error: "There is no more text to read." };
  const end = chunkEnd(lengths, cursor, CHUNK_CAP);
  if (end === cursor) return { error: "A paragraph in this PDF is too long to read." };
  // SAFETY: end is above cursor and at most elements.length, so elements[end - 1] exists.
  const last = elements[end - 1]!;
  current.chunkEnd = end;
  first.scrollIntoView({ block: "start" });
  const range = current.doc.createRange();
  range.setStartBefore(first);
  range.setEndAfter(last);
  return {
    range,
    more: end < elements.length || current.nextPage <= current.numPages
  };
}

async function readChunk(doc: Document, next: boolean): Promise<PdfReaderResult> {
  const wasOpen = reader !== null;
  try {
    return await readFrom(doc, next, wasOpen);
  } catch (error) {
    // A failed first open leaves no overlay behind.
    if (!wasOpen) closeReader();
    throw error;
  }
}

const openReader: PdfReaderHook = (doc, next) => {
  const run = queue.then(() => readChunk(doc, next));
  queue = run.then(
    () => {},
    () => {}
  );
  return run;
};

// SAFETY: pdf.js reads its in-thread worker from globalThis.pdfjsWorker; this bundle also sets the hook.
const hooks = globalThis as typeof globalThis & {
  pdfjsWorker?: unknown;
  __copyspeech_pdf__?: PdfReaderHook;
};
hooks.pdfjsWorker = pdfjsWorker;
hooks.__copyspeech_pdf__ = openReader;
