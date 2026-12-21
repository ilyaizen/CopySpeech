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
        id: "companion",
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
        id: "companion",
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
        id: "companion",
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
        id: "companion",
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

const seekFixture = `<html><head><title>Seek article</title></head><body>
  <nav>Navigation unrelated</nav>
  <article><h1>Seek article</h1><p class="byline">By Jane Doe</p>
    <div class="article-body"><p>${paragraph}</p>
      <p>${paragraph} Read <a href="#more">more here</a> too.</p>
      <p>${paragraph}</p></div>
  </article><footer>Footer unrelated</footer>
</body></html>`;

test("clicking read article text seeks playback only when the app takes seeks", async ({
  page
}) => {
  await page.route("http://localhost/reader-seek", (route) =>
    route.fulfill({ contentType: "text/html; charset=utf-8", body: seekFixture })
  );
  await page.goto("http://localhost/reader-seek");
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
        getURL: (asset: string) => asset,
        sendMessage: async (m: any) => {
          w.sent.push(m);
          if (m.type === "site-access") return true;
        },
        onMessage: { addListener: (listener: any) => (w.receive = listener) }
      }
    };
  });
  await page.addScriptTag({ path: path.resolve(import.meta.dirname, "../dist/content.js") });
  const capture = await page.evaluate(() => {
    let result: any;
    // SAFETY: receive is the fixture's content-script listener.
    (window as any).receive(
      { type: "capture", request_id: "seek-1", reader: true },
      {},
      (value: any) => (result = value)
    );
    return result;
  });
  const accept = (requestId: string, readingId: string, seek: boolean) =>
    page.evaluate(
      ({ token, requestId, readingId, seek }) => {
        // SAFETY: receive is the fixture's content-script listener.
        const receive = (window as any).receive;
        receive(
          {
            type: "native",
            document_token: token,
            event: {
              v: 1,
              type: "accepted",
              request_id: requestId,
              reading_id: readingId,
              skip: true,
              seek
            }
          },
          {},
          () => {}
        );
        // A playing state frame paints the pill: the reading is live.
        receive(
          {
            type: "native",
            document_token: token,
            event: {
              v: 1,
              type: "state",
              reading_id: readingId,
              seq: 1,
              status: "playing",
              word: { start: 0, end: "The".length },
              word_available: true
            }
          },
          {},
          () => {}
        );
      },
      { token: capture.document_token, requestId, readingId, seek }
    );
  // An app without the seek capability (older build): the pill lives, and a
  // click on the read text sends no control the old host would drop.
  await accept("seek-1", "r1", false);
  await expect(page.locator(".copyspeech-mark")).toHaveCount(1);
  const click = () => {
    const spot = page.evaluate(() => {
      const node = document.querySelector(".article-body p")!.firstChild!;
      const range = document.createRange();
      range.setStart(node, 0);
      range.setEnd(node, "The".length);
      const rect = range.getBoundingClientRect();
      return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
    });
    return spot.then(({ x, y }) => page.mouse.click(x, y));
  };
  // SAFETY: the fixture records the content script's sends on window.sent.
  const readControls = () =>
    page.evaluate(() => {
      // SAFETY: the fixture stubs window with the content script's chrome.
      const w = window as any;
      return w.sent.filter((m: any) => m.type === "control");
    });
  await click();
  expect(await readControls()).toEqual([]);
  // A click on page furniture outside the read text is a no-op too.
  await page.locator("nav").click({ position: { x: 4, y: 4 } });
  expect(await readControls()).toEqual([]);

  // With the capability advertised, the same click seeks and a link click
  // seeks instead of navigating.
  const second = await page.evaluate(() => {
    let result: any;
    // SAFETY: receive is the fixture's content-script listener.
    (window as any).receive(
      { type: "capture", request_id: "seek-2", reader: true },
      {},
      (value: any) => (result = value)
    );
    return result;
  });
  expect(second.text).toBe(capture.text);
  await accept("seek-2", "r2", true);
  await click();
  const controls = await readControls();
  const seek = controls.at(-1);
  expect(seek).toMatchObject({
    type: "control",
    document_token: capture.document_token,
    reading_id: "r2",
    action: "seek"
  });
  // The offset names the clicked position inside the captured article text.
  const expected = await page.evaluate(() => {
    const node = document.querySelector(".article-body p")!.firstChild!;
    const range = document.createRange();
    range.setStart(node, 0);
    range.setEnd(node, "The".length);
    const rect = range.getBoundingClientRect();
    const position = document.caretPositionFromPoint(
      rect.left + rect.width / 2,
      rect.top + rect.height / 2
    )!;
    // The clicked node starts the captured text, so its caret offset is the
    // anchor offset the control must carry.
    return { offset: position.offset, sameNode: position.offsetNode === node };
  });
  expect(expected.sameNode).toBe(true);
  expect(seek.offset).toBe(expected.offset);
  // The link sits inside the read text: seeking wins over navigating.
  const linkSpot = await page.evaluate(() => {
    const node = document.querySelector(".article-body a")!.firstChild!;
    const range = document.createRange();
    range.selectNodeContents(node);
    const rect = range.getBoundingClientRect();
    return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
  });
  await page.mouse.click(linkSpot.x, linkSpot.y);
  const afterLink = await readControls();
  expect(afterLink.at(-1).action).toBe("seek");
  expect(await page.evaluate(() => window.location.hash)).toBe("");
  // Modified clicks keep their native meaning: ctrl+click opens nothing new
  // here but must not seek.
  await click();
  await page.keyboard.down("Control");
  await page.mouse.click(linkSpot.x, linkSpot.y);
  await page.keyboard.up("Control");
  const afterModified = await readControls();
  expect(afterModified.at(-1)).toMatchObject({ action: "seek", reading_id: "r2" });
});

test("reader skips inline svg and math text inside an article instead of failing", async ({
  page
}) => {
  await page.route("http://localhost/reader-svg", (route) =>
    route.fulfill({
      contentType: "text/html; charset=utf-8",
      body: `<html><head><title>Chart article</title></head><body>
        <article><h1>Chart article</h1>
          <div class="article-body">
            <p>${paragraph}</p>
            <svg viewBox="0 0 100 40"><text x="10" y="20">SVG Chart Label</text></svg>
            <math><mi>x</mi></math>
            ${Array.from({ length: 4 }, () => `<p>${paragraph}</p>`).join("")}
          </div>
        </article>
      </body></html>`
    })
  );
  await page.goto("http://localhost/reader-svg");
  await page.evaluate(() => {
    // SAFETY: this fixture installs the chrome transport used by the content script.
    const w = window as any;
    w.chrome = {
      storage: {
        local: { get: async () => ({}), set: async () => {} },
        onChanged: { addListener: () => {} }
      },
      runtime: {
        id: "companion",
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
      { type: "capture", request_id: "svg", reader: true },
      {},
      (value: any) => (result = value)
    );
    return result;
  });
  expect(capture.text).toContain(paragraph);
  expect(capture.text).not.toContain("SVG Chart Label");
});
