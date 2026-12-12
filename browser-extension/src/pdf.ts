import * as pdfjs from "pdfjs-dist/build/pdf.mjs";
import * as pdfjsWorker from "pdfjs-dist/build/pdf.worker.mjs";
import { layoutPdf, type PdfBlock, type PdfPage, type PdfTextItem } from "./pdf-layout";
import { parsePdfBytesReply } from "./protocol";

/** The hook's answer: the article element to read, or the reason there is none. */
export type PdfReaderResult = { article: HTMLElement } | { error: string };
/** The one global this bundle sets. content.ts calls it on a PDF tab. */
export type PdfReaderHook = (doc: Document) => Promise<PdfReaderResult>;

const OVERLAY = "data-copyspeech-pdf";
// Below the caption glide mark (2147483646) and the playback box (2147483647).
const OVERLAY_Z_INDEX = 2147483645;
const STYLE = `
[${OVERLAY}] { position: fixed; inset: 0; z-index: ${OVERLAY_Z_INDEX}; overflow: auto; background: #fbfaf7; color: #1d1d1f; font: 1.125rem/1.6 Georgia, "Times New Roman", serif; }
@media (prefers-color-scheme: dark) { [${OVERLAY}] { background: #1c1c1e; color: #e5e5e7; } }
[${OVERLAY}] article { box-sizing: border-box; max-width: 70ch; margin: 0 auto; padding: 4rem 1.5rem 6rem; }
[${OVERLAY}] h1, [${OVERLAY}] h2, [${OVERLAY}] h3 { font-family: system-ui, sans-serif; line-height: 1.25; }
[${OVERLAY}] ul { padding-left: 1.5em; }
[${OVERLAY}] button { position: fixed; top: 0.75rem; right: 0.75rem; font: inherit; font-size: 0.875rem; padding: 0.25rem 0.75rem; border: 1px solid currentColor; border-radius: 6px; background: transparent; color: inherit; cursor: pointer; }
[${OVERLAY}] button:focus-visible { outline: 2px solid #1672de; outline-offset: 2px; }
`;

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

/** Text items of every page, in pdf.js order, in the shape layoutPdf reads. */
async function extractPages(data: Uint8Array): Promise<PdfPage[]> {
  const task = pdfjs.getDocument({ data });
  const source = await task.promise;
  try {
    const pages: PdfPage[] = [];
    for (let number = 1; number <= source.numPages; number++) {
      const page = await source.getPage(number);
      const { width, height } = page.getViewport({ scale: 1 });
      const content = await page.getTextContent();
      const items: PdfTextItem[] = [];
      for (const item of content.items) {
        // Marked-content markers have no str and carry no text.
        if (!("str" in item)) continue;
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
      pages.push({ width, height, items });
    }
    return pages;
  } finally {
    await task.destroy();
  }
}

function findArticle(doc: Document): HTMLElement | null {
  return doc.querySelector<HTMLElement>(`[${OVERLAY}] article`);
}

/** Render the blocks into a full-viewport overlay. Text is set with textContent: PDF text is untrusted. */
function mount(doc: Document, blocks: PdfBlock[]): HTMLElement {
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
  const article = doc.createElement("article");
  let list: HTMLUListElement | null = null;
  for (const block of blocks) {
    if (block.kind === "item") {
      // Consecutive list items share one <ul>.
      if (list === null) {
        list = doc.createElement("ul");
        article.append(list);
      }
      const li = doc.createElement("li");
      li.textContent = block.text;
      list.append(li);
      continue;
    }
    list = null;
    const element = doc.createElement(block.kind === "heading" ? `h${block.level}` : "p");
    element.textContent = block.text;
    article.append(element);
  }
  // Closing removes the overlay; the content script stops a reading whose text leaves the page.
  const dismiss = () => {
    doc.removeEventListener("keydown", onKey, true);
    overlay.remove();
  };
  const onKey = (event: KeyboardEvent) => {
    if (event.key === "Escape") dismiss();
  };
  close.addEventListener("click", dismiss);
  doc.addEventListener("keydown", onKey, true);
  overlay.append(style, close, article);
  doc.body.append(overlay);
  // A dialog takes focus, so Escape reaches it; the viewer keeps focus otherwise.
  close.focus();
  return article;
}

async function openReader(doc: Document): Promise<PdfReaderResult> {
  const open = findArticle(doc);
  if (open !== null) return { article: open };
  const blocks = layoutPdf(await extractPages(await pdfBytes(doc)));
  if (blocks.length === 0) return { error: "This PDF has no selectable text." };
  // Another toolbar click may have mounted the overlay while this one parsed.
  return { article: findArticle(doc) ?? mount(doc, blocks) };
}

// SAFETY: pdf.js reads its in-thread worker from globalThis.pdfjsWorker; this bundle also sets the hook.
const hooks = globalThis as typeof globalThis & {
  pdfjsWorker?: unknown;
  __copyspeech_pdf__?: PdfReaderHook;
};
hooks.pdfjsWorker = pdfjsWorker;
hooks.__copyspeech_pdf__ = openReader;
