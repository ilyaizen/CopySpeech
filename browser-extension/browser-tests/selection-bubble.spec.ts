import { test, expect, type Page } from "@playwright/test";
import path from "node:path";

const FIXTURE = '<main><p id="source">Read this <b>sentence</b> aloud.</p><p>other</p></main>';

async function loadPage(page: Page, selectionBubble: boolean) {
  await page.route("http://localhost/bubble", (r) =>
    r.fulfill({ contentType: "text/html; charset=utf-8", body: FIXTURE })
  );
  await page.goto("http://localhost/bubble");
  await page.evaluate((enabled) => {
    // SAFETY: test fixture installs an untyped chrome stub on the page; window typing cannot know it.
    const w = window as any;
    w.sent = [];
    w.settings = { selectionBubble: enabled };
    w.chrome = {
      storage: {
        local: { get: async () => w.settings, set: async () => {} },
        onChanged: { addListener: (f: any) => (w.settingsChanged = f) }
      },
      runtime: {
        getURL: (asset: string) => `chrome-extension://copyspeech/${asset}`,
        sendMessage: async (m: any) => {
          w.sent.push(m);
          if (m.type === "site-access") return true;
        },
        onMessage: { addListener: (f: any) => (w.receive = f) }
      }
    };
  }, selectionBubble);
  await page.addScriptTag({ path: path.resolve(import.meta.dirname, "../dist/content.js") });
  // The site-access reply enables the bubble; wait for it before selecting.
  // SAFETY: test fixture installs an untyped chrome stub on the page; window typing cannot know it.
  await expect
    .poll(() =>
      page.evaluate(() => (window as any).sent.some((m: any) => m.type === "site-access"))
    )
    .toBe(true);
  await page.evaluate(() => new Promise((r) => setTimeout(r, 0)));
}

async function selectSource(page: Page) {
  await page.evaluate(() => {
    const range = document.createRange();
    range.selectNodeContents(document.querySelector("#source")!);
    getSelection()!.removeAllRanges();
    getSelection()!.addRange(range);
  });
}

test("Read aloud bubble appears on selection, reads it on click, and keeps the selection", async ({
  page
}) => {
  await loadPage(page, true);
  const bubble = page.getByRole("button", { name: "Read aloud with CopySpeech" });
  await expect(bubble).toHaveCount(0);
  await selectSource(page);
  await expect(bubble).toBeVisible();
  await bubble.click();
  // The click must not clear the selection: the worker reads the live selection.
  expect(await page.evaluate(() => getSelection()!.toString())).toBe("Read this sentence aloud.");
  // SAFETY: test fixture installs an untyped chrome stub on the page; window typing cannot know it.
  expect(await page.evaluate(() => (window as any).sent.at(-1))).toEqual({ type: "read-bubble" });
  await expect(bubble).toHaveCount(0);
});

test("Read aloud bubble stays hidden while the setting is off", async ({ page }) => {
  await loadPage(page, false);
  await selectSource(page);
  await page.evaluate(() => new Promise((r) => setTimeout(r, 50)));
  await expect(page.getByRole("button", { name: "Read aloud with CopySpeech" })).toHaveCount(0);
});

test("Read aloud bubble hides when the selection collapses", async ({ page }) => {
  await loadPage(page, true);
  const bubble = page.getByRole("button", { name: "Read aloud with CopySpeech" });
  await selectSource(page);
  await expect(bubble).toBeVisible();
  await page.evaluate(() => getSelection()!.removeAllRanges());
  await expect(bubble).toHaveCount(0);
});
