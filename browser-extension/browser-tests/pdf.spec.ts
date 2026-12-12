/// <reference types="node" />
import { test, expect, type Page } from "@playwright/test";
import path from "node:path";
import type { CopyCommand, NativeEvent } from "../src/protocol";

// A small PDF with one Helvetica page per content stream. The text is ASCII, so
// string offsets are byte offsets and the xref table can use them directly.
function makePdf(streams: string[]): Buffer {
  const count = streams.length;
  const fontId = 3 + 2 * count;
  const objects: string[] = [];
  objects[1] = "<< /Type /Catalog /Pages 2 0 R >>";
  objects[2] = `<< /Type /Pages /Kids [${streams.map((_, i) => `${3 + 2 * i} 0 R`).join(" ")}] /Count ${count} >>`;
  streams.forEach((stream, i) => {
    const page = 3 + 2 * i;
    objects[page] =
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents ${page + 1} 0 R ` +
      `/Resources << /Font << /F1 ${fontId} 0 R >> >> >>`;
    objects[page + 1] = `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`;
  });
  objects[fontId] = "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>";
  let body = "%PDF-1.4\n";
  const offsets: number[] = [];
  for (let id = 1; id <= fontId; id++) {
    offsets[id] = body.length;
    body += `${id} 0 obj\n${objects[id]}\nendobj\n`;
  }
  const xref = body.length;
  body += `xref\n0 ${fontId + 1}\n0000000000 65535 f \n`;
  for (let id = 1; id <= fontId; id++)
    body += `${String(offsets[id]).padStart(10, "0")} 00000 n \n`;
  body += `trailer\n<< /Size ${fontId + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(body, "latin1");
}

const title = "Quiet Harbor";
const sentences = [
  "The lighthouse keeper logged every passing ship.",
  "Each entry noted the weather and the tide."
];
const textPage = [
  `BT /F1 24 Tf 72 720 Td (${title}) Tj ET`,
  `BT /F1 12 Tf 72 680 Td (${sentences[0]}) Tj 0 -16 Td (${sentences[1]}) Tj ET`
].join("\n");

// Installs the fake chrome transport the content script expects, then loads the
// real pdf.js bundle and the content script into the page's main world, as reader.spec does.
// Pass false to leave pdf.js out: the worker injects it only when the page reports pdf: true.
// `sent` records the control messages a reading sends to the worker.
async function install(page: Page, withPdfJs = true) {
  await page.evaluate(() => {
    // SAFETY: this fixture installs the chrome transport used by the content script.
    const w = window as any;
    w.sent = [];
    w.chrome = {
      storage: {
        local: { get: async () => ({}), set: async () => {} },
        onChanged: { addListener: () => {} }
      },
      runtime: {
        getURL: (asset: string) => `chrome-extension://copyspeech/${asset}`,
        sendMessage: async (message: CopyCommand) => {
          w.sent.push(message);
          return false;
        },
        onMessage: { addListener: (listener: any) => (w.receive = listener) }
      }
    };
  });
  if (withPdfJs) await loadPdfJs(page);
  await page.addScriptTag({ path: path.resolve(import.meta.dirname, "../dist/content.js") });
}

// What the worker's injection does on a PDF tab: evaluate the pdf.js bundle in the page.
function loadPdfJs(page: Page) {
  return page.addScriptTag({ path: path.resolve(import.meta.dirname, "../dist/pdf.js") });
}

// Sends one message to the content script and resolves with its reply.
function ask(page: Page, message: CopyCommand) {
  return page.evaluate(
    (m) =>
      new Promise((resolve) => {
        // SAFETY: receive is the fixture's content-script listener.
        (window as any).receive(m, {}, resolve);
      }),
    message
  );
}

// Relays a native event to the content script, as the worker does for a reading.
function relay(page: Page, token: string, event: NativeEvent) {
  return page.evaluate(
    ({ token, event }) => {
      // SAFETY: receive is the fixture's content-script listener.
      (window as any).receive({ type: "native", document_token: token, event }, {}, () => {});
    },
    { token, event }
  );
}

async function servePdf(page: Page, url: string, body: Buffer) {
  await page.route(url, (route) => route.fulfill({ contentType: "application/pdf", body }));
  await page.goto(url);
  await page.waitForFunction(() => document.contentType === "application/pdf");
}

test("a PDF page reports pdf:true, then reads its text into a reader overlay", async ({ page }) => {
  await servePdf(page, "http://localhost/doc.pdf", makePdf([textPage]));
  await install(page, false);
  const plain = await ask(page, { type: "capture", request_id: "plain" });
  expect(plain).toEqual({ empty: true, pdf: true });
  await loadPdfJs(page);
  // SAFETY: the capture reply is untyped page JSON; the assertions below check each field they read.
  const reader = (await ask(page, { type: "capture", request_id: "reader", reader: true })) as any;
  expect(reader.text).toContain(sentences[0]);
  expect(reader.text).toContain(sentences[1]);
  expect(reader.text).toContain(title);
  expect(reader.document_token).toEqual(expect.any(String));
  const overlay = page.locator("[data-copyspeech-pdf]");
  await expect(overlay).toHaveCount(1);
  await expect(overlay.locator("article h1")).toHaveText(title);
  await expect(overlay.locator("article p")).toContainText(sentences[0]!);
});

test("once the reader is loaded, a toolbar capture reports pdf:false and a reader capture still opens", async ({
  page
}) => {
  await servePdf(page, "http://localhost/doc.pdf", makePdf([textPage]));
  await install(page, false);
  expect(await ask(page, { type: "capture", request_id: "plain" })).toEqual({
    empty: true,
    pdf: true
  });
  await loadPdfJs(page);
  // SAFETY: the capture reply is untyped page JSON; the assertions below check each field they read.
  const first = (await ask(page, { type: "capture", request_id: "first", reader: true })) as any;
  expect(first.text).toContain(sentences[0]);
  expect(await page.evaluate(() => document.contentType)).toBe("application/pdf");
  // The worker injects pdf.js only on pdf: true, so a loaded reader must answer false.
  const plain = await ask(page, { type: "capture", request_id: "plain-again" });
  expect(plain).toEqual({ empty: true, pdf: false });
  // SAFETY: the capture reply is untyped page JSON; the assertions below check each field they read.
  const second = (await ask(page, { type: "capture", request_id: "second", reader: true })) as any;
  expect(second.text).toContain(sentences[0]);
  await expect(page.locator("[data-copyspeech-pdf]")).toHaveCount(1);
});

test("a state frame paints the spoken word inside the reader overlay", async ({ page }) => {
  await servePdf(page, "http://localhost/doc.pdf", makePdf([textPage]));
  await install(page);
  // SAFETY: the capture reply is untyped page JSON; the assertions below check each field they read.
  const reader = (await ask(page, { type: "capture", request_id: "paint", reader: true })) as any;
  const start = reader.text.indexOf("lighthouse");
  expect(start).toBeGreaterThan(0);
  await relay(page, reader.document_token, {
    v: 1,
    type: "accepted",
    request_id: "paint",
    reading_id: "r",
    skip: false,
    seek: true
  });
  await relay(page, reader.document_token, {
    v: 1,
    type: "state",
    reading_id: "r",
    seq: 1,
    status: "playing",
    word: { start, end: start + "lighthouse".length },
    word_available: true
  });
  await expect(page.locator(".copyspeech-mark")).toHaveCount(1);
  const geometry = await page.evaluate(() => {
    const overlay = document.querySelector("[data-copyspeech-pdf]")!;
    const mark = document.querySelector(".copyspeech-mark")!;
    const walker = document.createTreeWalker(overlay, NodeFilter.SHOW_TEXT);
    let node = walker.nextNode();
    while (node && !node.textContent?.includes("lighthouse")) node = walker.nextNode();
    const at = node?.textContent?.indexOf("lighthouse") ?? -1;
    const range = document.createRange();
    range.setStart(node!, at);
    range.setEnd(node!, at + "lighthouse".length);
    const word = range.getBoundingClientRect();
    const pill = mark.getBoundingClientRect();
    const cx = pill.left + pill.width / 2;
    const cy = pill.top + pill.height / 2;
    return {
      centerDx: Math.abs(cx - (word.left + word.width / 2)),
      centerDy: Math.abs(cy - (word.top + word.height / 2)),
      // The pill sits above the overlay, and the overlay is what the viewer shows at that point.
      overlayAtPill: overlay.contains(document.elementFromPoint(cx, cy)),
      zIndex: getComputedStyle(mark).zIndex
    };
  });
  expect(geometry.centerDx).toBeLessThan(4);
  expect(geometry.centerDy).toBeLessThan(4);
  expect(geometry.overlayAtPill).toBe(true);
  expect(geometry.zIndex).toBe("2147483646");
});

test("closing the overlay stops the reading and clears its highlight", async ({ page }) => {
  await servePdf(page, "http://localhost/doc.pdf", makePdf([textPage]));
  await install(page);
  // SAFETY: the capture reply is untyped page JSON; the assertions below check each field they read.
  const reader = (await ask(page, { type: "capture", request_id: "close", reader: true })) as any;
  await relay(page, reader.document_token, {
    v: 1,
    type: "accepted",
    request_id: "close",
    reading_id: "r-close",
    skip: false,
    seek: true
  });
  await relay(page, reader.document_token, {
    v: 1,
    type: "state",
    reading_id: "r-close",
    seq: 1,
    status: "playing",
    word: { start: 0, end: 3 },
    word_available: true
  });
  await expect(page.locator(".copyspeech-mark")).toHaveCount(1);
  await page.getByRole("button", { name: "Close reader view" }).click();
  await expect(page.locator("[data-copyspeech-pdf]")).toHaveCount(0);
  await expect(page.locator(".copyspeech-mark")).toHaveCount(0);
  const stops = await page.evaluate(() =>
    // SAFETY: sent is the fixture's record of control messages.
    (window as any).sent.filter((m: any) => m.type === "control" && m.action === "stop")
  );
  expect(stops).toEqual([expect.objectContaining({ reading_id: "r-close" })]);
});

test("Escape closes the reader overlay", async ({ page }) => {
  await servePdf(page, "http://localhost/doc.pdf", makePdf([textPage]));
  await install(page);
  await ask(page, { type: "capture", request_id: "escape", reader: true });
  await expect(page.locator("[data-copyspeech-pdf]")).toHaveCount(1);
  await page.keyboard.press("Escape");
  await expect(page.locator("[data-copyspeech-pdf]")).toHaveCount(0);
});

test("a PDF with no selectable text reports the error and leaves no overlay", async ({ page }) => {
  await servePdf(page, "http://localhost/blank.pdf", makePdf(["0 0 m 100 100 l S"]));
  await install(page);
  const reply = await ask(page, { type: "capture", request_id: "blank", reader: true });
  expect(reply).toEqual({ error: "This PDF has no selectable text." });
  await expect(page.locator("[data-copyspeech-pdf]")).toHaveCount(0);
});

test("a PDF over the text limit keeps the overlay, and a selection inside it reads normally", async ({
  page
}) => {
  // pdf.js reports only the glyphs inside the page box, so the long text wraps into
  // numbered lines that fit: 22 pages of 40 lines of 14 tokens, about 77k characters.
  const longPages = Array.from({ length: 22 }, (_, pageIndex) =>
    [
      "BT /F1 10 Tf 72 760 Td",
      ...Array.from({ length: 40 }, (_, line) => {
        const first = (pageIndex * 40 + line) * 14;
        const words = Array.from({ length: 14 }, (_, w) => `w${first + w}`).join(" ");
        return `(${words}) Tj 0 -14 Td`;
      }),
      "ET"
    ].join("\n")
  );
  await servePdf(page, "http://localhost/long.pdf", makePdf([...longPages, textPage]));
  await install(page);
  const reply = await ask(page, { type: "capture", request_id: "long", reader: true });
  expect(reply).toEqual({
    error: "PDF exceeds 65,536 UTF-16 units. Select a passage in the reader view."
  });
  await expect(page.locator("[data-copyspeech-pdf]")).toHaveCount(1);
  // Select one sentence by its text node, so the selection is exactly that sentence.
  await page.evaluate((sentence) => {
    const walker = document.createTreeWalker(
      document.querySelector("[data-copyspeech-pdf]")!,
      NodeFilter.SHOW_TEXT
    );
    let node = walker.nextNode();
    while (node && !node.textContent?.includes(sentence)) node = walker.nextNode();
    const at = node?.textContent?.indexOf(sentence) ?? -1;
    const range = document.createRange();
    range.setStart(node!, at);
    range.setEnd(node!, at + sentence.length);
    getSelection()!.removeAllRanges();
    getSelection()!.addRange(range);
  }, sentences[0]!);
  // SAFETY: the capture reply is untyped page JSON; the assertions below check each field they read.
  const selected = (await ask(page, { type: "capture", request_id: "selected" })) as any;
  expect(selected.text).toBe(sentences[0]);
});
