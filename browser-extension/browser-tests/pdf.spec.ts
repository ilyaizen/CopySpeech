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
        id: "companion",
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

// Routes the PDF at url without its hash, then opens it with hash, such as "#page=2".
async function servePdf(page: Page, url: string, body: Buffer, hash = "") {
  await page.route(url, (route) => route.fulfill({ contentType: "application/pdf", body }));
  await page.goto(url + hash);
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

// 22 pages of 40 lines of 14 tokens, then the title page. pdf.js drops glyphs outside
// the page box, so 14 tokens per 10 pt line keeps each line on the page. About 77k characters.
// Lines start at y 700, below the top 8% band where layout treats lines as running headers.
// Every 10th line leaves a 28 pt gap, so layout starts a new paragraph. Without it, the
// whole page would be one paragraph, longer than the 65,536 cap.
function longPdf(): Buffer {
  const longPages = Array.from({ length: 22 }, (_, pageIndex) =>
    [
      "BT /F1 10 Tf 72 700 Td",
      ...Array.from({ length: 40 }, (_, line) => {
        const first = (pageIndex * 40 + line) * 14;
        const words = Array.from({ length: 14 }, (_, w) => `w${first + w}`).join(" ");
        const leading = (line + 1) % 10 === 0 ? 28 : 14;
        return `(${words}) Tj 0 -${leading} Td`;
      }),
      "ET"
    ].join("\n")
  );
  return makePdf([...longPages, textPage]);
}

// Three pages, each with one line no other page repeats.
const pageLines = ["Alpha page text.", "Bravo page text.", "Charlie page text."];
function threePagePdf(): Buffer {
  return makePdf(pageLines.map((line) => `BT /F1 12 Tf 72 680 Td (${line}) Tj ET`));
}

// The w<number> tokens of a capture, in reading order.
function tokens(text: string): number[] {
  return Array.from(text.matchAll(/\bw(\d+)\b/g), (m) => Number(m[1]));
}

// The messages the content script sent to the worker, in order.
function sent(page: Page): Promise<CopyCommand[]> {
  return page.evaluate(() => {
    // SAFETY: sent is the fixture's record of runtime messages; install() sets it.
    return (window as any).sent;
  });
}

function readPdf(messages: CopyCommand[]) {
  return messages.filter((m) => m.type === "read-pdf");
}

test("a PDF over the text limit reads in chunks until its text ends", async ({ page }) => {
  await servePdf(page, "http://localhost/long.pdf", longPdf());
  await install(page);
  const chunks: string[] = [];
  // Each completed chunk asks for the next one. The loop stops after the chunk that asks for no more.
  for (let index = 1; index <= 10; index++) {
    const message: CopyCommand = {
      type: "capture",
      request_id: `long-${index}`,
      reader: true,
      next: index > 1
    };
    // SAFETY: the capture reply is untyped page JSON; the assertions below check each field they read.
    const reply = (await ask(page, message)) as any;
    expect(reply.text.length).toBeGreaterThan(0);
    expect(reply.text.length).toBeLessThanOrEqual(65536);
    chunks.push(reply.text);
    await relay(page, reply.document_token, {
      v: 1,
      type: "accepted",
      request_id: `long-${index}`,
      reading_id: `long-r${index}`,
      skip: false,
      seek: true
    });
    await relay(page, reply.document_token, {
      v: 1,
      type: "state",
      reading_id: `long-r${index}`,
      seq: 1,
      status: "completed",
      word: null,
      word_available: true
    });
    if (readPdf(await sent(page)).length < index) break;
  }
  // One read-pdf per chunk that had text after it, and none after the last chunk.
  expect(readPdf(await sent(page))).toHaveLength(chunks.length - 1);
  expect(chunks.length).toBeGreaterThan(1);
  expect(chunks[0]?.startsWith("w0 ")).toBe(true);
  expect(chunks[0]).not.toContain(sentences[0]);
  expect(tokens(chunks[1] ?? "")[0]).toBe(tokens(chunks[0] ?? "").at(-1)! + 1);
  // Together the chunks hold every token once, in order: no gap and no overlap.
  expect(chunks.flatMap(tokens)).toEqual(Array.from({ length: 22 * 40 * 14 }, (_, i) => i));
  expect(chunks.at(-1)).toContain(sentences[0]);
  await expect(page.locator("[data-copyspeech-pdf]")).toHaveCount(1);
});

test("a text selection inside the long PDF's reader view reads normally", async ({ page }) => {
  await servePdf(page, "http://localhost/long.pdf", longPdf());
  await install(page);
  await ask(page, { type: "capture", request_id: "open", reader: true });
  const line = Array.from({ length: 14 }, (_, w) => `w${w}`).join(" ");
  // Select the first line by its text node, so the selection is exactly that line.
  await page.evaluate((text) => {
    const walker = document.createTreeWalker(
      document.querySelector("[data-copyspeech-pdf]")!,
      NodeFilter.SHOW_TEXT
    );
    let node = walker.nextNode();
    while (node && !node.textContent?.includes(text)) node = walker.nextNode();
    const at = node?.textContent?.indexOf(text) ?? -1;
    const range = document.createRange();
    range.setStart(node!, at);
    range.setEnd(node!, at + text.length);
    getSelection()!.removeAllRanges();
    getSelection()!.addRange(range);
  }, line);
  // SAFETY: the capture reply is untyped page JSON; the assertions below check each field they read.
  const selected = (await ask(page, { type: "capture", request_id: "selected" })) as any;
  expect(selected.text).toBe(line);
});

test("a cancelled reading does not continue to the next chunk", async ({ page }) => {
  await servePdf(page, "http://localhost/long.pdf", longPdf());
  await install(page);
  // SAFETY: the capture reply is untyped page JSON; the assertions below check each field they read.
  const first = (await ask(page, { type: "capture", request_id: "cancel", reader: true })) as any;
  await relay(page, first.document_token, {
    v: 1,
    type: "accepted",
    request_id: "cancel",
    reading_id: "cancel-r",
    skip: false,
    seek: true
  });
  await relay(page, first.document_token, {
    v: 1,
    type: "state",
    reading_id: "cancel-r",
    seq: 1,
    status: "playing",
    word: { start: 0, end: 2 },
    word_available: true
  });
  await expect(page.locator(".copyspeech-mark")).toHaveCount(1);
  await relay(page, first.document_token, {
    v: 1,
    type: "state",
    reading_id: "cancel-r",
    seq: 2,
    status: "cancelled",
    word: null,
    word_available: true
  });
  // The reading ended, so its highlight is gone and no next chunk is requested.
  await expect(page.locator(".copyspeech-mark")).toHaveCount(0);
  expect(readPdf(await sent(page))).toEqual([]);
});

test("#page=N opens the reader at that page", async ({ page }) => {
  await servePdf(page, "http://localhost/three.pdf", threePagePdf(), "#page=2");
  await install(page);
  // SAFETY: the capture reply is untyped page JSON; the assertions below check each field they read.
  const reader = (await ask(page, { type: "capture", request_id: "hash", reader: true })) as any;
  const overlay = page.locator("[data-copyspeech-pdf]");
  await expect(overlay.locator("input[type=number]")).toHaveValue("2");
  await expect(overlay.locator("form span")).toHaveText("of 3");
  expect(reader.text).toContain("Bravo page text.");
  expect(reader.text).toContain("Charlie page text.");
  expect(reader.text).not.toContain("Alpha page text.");
});

test("the start-page form reads from the page it holds", async ({ page }) => {
  await servePdf(page, "http://localhost/three.pdf", threePagePdf());
  await install(page);
  // SAFETY: the capture reply is untyped page JSON; the assertions below check each field they read.
  const first = (await ask(page, { type: "capture", request_id: "form-1", reader: true })) as any;
  expect(first.text).toContain("Alpha page text.");
  const overlay = page.locator("[data-copyspeech-pdf]");
  await overlay.locator("input[type=number]").fill("3");
  await overlay.getByRole("button", { name: "Read", exact: true }).click();
  expect(await sent(page)).toContainEqual({ type: "read-pdf", next: false });
  // SAFETY: the capture reply is untyped page JSON; the assertions below check each field they read.
  const second = (await ask(page, { type: "capture", request_id: "form-2", reader: true })) as any;
  expect(second.text).toContain("Charlie page text.");
  expect(second.text).not.toContain("Alpha page text.");
  expect(second.text).not.toContain("Bravo page text.");
  await expect(page.locator("[data-copyspeech-pdf]")).toHaveCount(1);
});

test("reopening at the same page reads from the top again in the same overlay", async ({
  page
}) => {
  await servePdf(page, "http://localhost/three.pdf", threePagePdf());
  await install(page);
  // SAFETY: the capture reply is untyped page JSON; the assertions below check each field they read.
  const first = (await ask(page, { type: "capture", request_id: "again-1", reader: true })) as any;
  // SAFETY: the capture reply is untyped page JSON; the assertions below check each field they read.
  const second = (await ask(page, { type: "capture", request_id: "again-2", reader: true })) as any;
  expect(second.text).toBe(first.text);
  await expect(page.locator("[data-copyspeech-pdf]")).toHaveCount(1);
});
