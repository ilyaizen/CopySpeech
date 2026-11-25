/// <reference types="node" />
import { test, expect } from "@playwright/test";
import path from "node:path";

const paragraph =
  "The original article contains useful information for every reader. " +
  "This sentence gives the parser enough meaningful content to recognize the article, " +
  "while the highlighted words remain in the original page.";

test("reader captures article text without navigation and paints its original word", async ({
  page
}) => {
  await page.route("http://localhost/reader", (route) =>
    route.fulfill({
      contentType: "text/html; charset=utf-8",
      body: `<html><head><title>Article headline</title></head><body>
        <nav>Navigation unrelated</nav>
        <article><h1>Article headline</h1><p class="byline">By Jane Doe</p>
          <div class="article-body">${Array.from({ length: 5 }, () => `<p>${paragraph}</p>`).join("")}
          <aside>Advertisement unrelated</aside></div>
        </article><footer>Footer unrelated</footer>
      </body></html>`
    })
  );
  await page.goto("http://localhost/reader");
  await page.evaluate(() => {
    // SAFETY: this fixture installs the chrome transport used by the content script.
    const w = window as any;
    w.chrome = {
      storage: {
        local: { get: async () => ({}), set: async () => {} },
        onChanged: { addListener: () => {} }
      },
      runtime: {
        getURL: (asset: string) => `chrome-extension://copyspeech/${asset}`,
        sendMessage: async () => false,
        onMessage: { addListener: (listener: any) => (w.receive = listener) }
      }
    };
  });
  await page.addScriptTag({ path: path.resolve(import.meta.dirname, "../dist/content.js") });
  const capture = await page.evaluate(() => {
    let result: any;
    // SAFETY: receive is the fixture's content-script listener.
    (window as any).receive(
      { type: "capture", request_id: "reader", reader: true },
      {},
      (value: any) => (result = value)
    );
    return result;
  });
  expect(capture.text).toContain(paragraph);
  expect(capture.text).not.toMatch(
    /Navigation unrelated|Advertisement unrelated|Footer unrelated|Article headline|Jane Doe/
  );
  const start = capture.text.indexOf("original article");
  await page.evaluate(
    ({ token, start }) => {
      // SAFETY: receive is the fixture's content-script listener.
      const receive = (window as any).receive;
      receive(
        {
          type: "native",
          document_token: token,
          event: { v: 1, type: "accepted", request_id: "reader", reading_id: "r" }
        },
        {},
        () => {}
      );
      receive(
        {
          type: "native",
          document_token: token,
          event: {
            v: 1,
            type: "state",
            reading_id: "r",
            seq: 1,
            status: "playing",
            word: { start, end: start + "original".length },
            word_available: true
          }
        },
        {},
        () => {}
      );
    },
    { token: capture.document_token, start }
  );
  await expect(page.locator(".copyspeech-mark")).toHaveCount(1);
  const geometry = await page.evaluate(() => {
    const mark = document.querySelector(".copyspeech-mark")!.getBoundingClientRect();
    const paragraph = document.querySelector(".article-body p")!.getBoundingClientRect();
    return { inside: mark.top >= paragraph.top - 3 && mark.bottom <= paragraph.bottom + 3 };
  });
  expect(geometry.inside).toBe(true);
});

test("reader refuses empty articles and preserves a selection that appears before capture", async ({
  page
}) => {
  await page.route("http://localhost/reader-empty", (route) =>
    route.fulfill({ contentType: "text/html", body: "<main><p id='source'>Short text</p></main>" })
  );
  await page.goto("http://localhost/reader-empty");
  await page.evaluate(() => {
    // SAFETY: this fixture installs the chrome transport used by the content script.
    const w = window as any;
    w.chrome = {
      storage: {
        local: { get: async () => ({}), set: async () => {} },
        onChanged: { addListener: () => {} }
      },
      runtime: {
        getURL: (asset: string) => asset,
        sendMessage: async () => false,
        onMessage: { addListener: (listener: any) => (w.receive = listener) }
      }
    };
  });
  await page.addScriptTag({ path: path.resolve(import.meta.dirname, "../dist/content.js") });
  const empty = await page.evaluate(() => {
    let result: any;
    // SAFETY: receive is the fixture's content-script listener.
    (window as any).receive(
      { type: "capture", request_id: "empty", reader: true },
      {},
      (value: any) => (result = value)
    );
    return result;
  });
  expect(empty.error).toBe("No readable article found. Select text to read it.");
  const selection = await page.evaluate(() => {
    const range = document.createRange();
    range.selectNodeContents(document.querySelector("#source")!);
    getSelection()!.addRange(range);
    let reader: any;
    let selected: any;
    // SAFETY: receive is the fixture's content-script listener.
    const receive = (window as any).receive;
    receive(
      { type: "capture", request_id: "late", reader: true },
      {},
      (value: any) => (reader = value)
    );
    receive({ type: "capture", request_id: "selection" }, {}, (value: any) => (selected = value));
    return { reader, selected, selection: getSelection()!.toString() };
  });
  expect(selection.reader.error).toBe("Selection changed. Try again.");
  expect(selection.selected.text).toBe("Short text");
  expect(selection.selection).toBe("Short text");
});

test("parsing does not fetch images from the cloned page", async ({ page }) => {
  let imageRequests = 0;
  await page.route("http://localhost/**", (route) => {
    if (route.request().url().endsWith("/reader-network")) {
      return route.fulfill({
        contentType: "text/html",
        body: `<article>${Array.from({ length: 5 }, () => `<p>${paragraph}</p>`).join("")}<img data-src="http://localhost/lazy-reader-image.png" alt=""></article>`
      });
    }
    imageRequests++;
    return route.fulfill({ status: 204 });
  });
  await page.goto("http://localhost/reader-network");
  await page.evaluate(() => {
    // SAFETY: this fixture installs the chrome transport used by the content script.
    const w = window as any;
    w.chrome = {
      storage: {
        local: { get: async () => ({}), set: async () => {} },
        onChanged: { addListener: () => {} }
      },
      runtime: {
        getURL: (asset: string) => asset,
        sendMessage: async () => false,
        onMessage: { addListener: (listener: any) => (w.receive = listener) }
      }
    };
  });
  await page.addScriptTag({ path: path.resolve(import.meta.dirname, "../dist/content.js") });
  const before = imageRequests;
  const capture = await page.evaluate(() => {
    let result: any;
    // SAFETY: receive is the fixture's content-script listener.
    (window as any).receive(
      { type: "capture", request_id: "network", reader: true },
      {},
      (value: any) => (result = value)
    );
    return result;
  });
  expect(capture.text).toContain(paragraph);
  await page.waitForTimeout(100);
  expect(imageRequests).toBe(before);
});

test("reader refuses an article over the native text limit", async ({ page }) => {
  await page.route("http://localhost/reader-long", (route) =>
    route.fulfill({
      contentType: "text/html",
      body: `<article>${Array.from({ length: 450 }, () => `<p>${paragraph}</p>`).join("")}</article>`
    })
  );
  await page.goto("http://localhost/reader-long");
  await page.evaluate(() => {
    // SAFETY: this fixture installs the chrome transport used by the content script.
    const w = window as any;
    w.chrome = {
      storage: {
        local: { get: async () => ({}), set: async () => {} },
        onChanged: { addListener: () => {} }
      },
      runtime: {
        getURL: (asset: string) => asset,
        sendMessage: async () => false,
        onMessage: { addListener: (listener: any) => (w.receive = listener) }
      }
    };
  });
  await page.addScriptTag({ path: path.resolve(import.meta.dirname, "../dist/content.js") });
  const capture = await page.evaluate(() => {
    let result: any;
    // SAFETY: receive is the fixture's content-script listener.
    (window as any).receive(
      { type: "capture", request_id: "long", reader: true },
      {},
      (value: any) => (result = value)
    );
    return result;
  });
  expect(capture.error).toBe("Article exceeds 65,536 UTF-16 units. Select a shorter passage.");
});
