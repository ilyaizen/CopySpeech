import { test, expect, type Page } from "@playwright/test";
import path from "node:path";

// Serve the built options page and its assets; abort every other request.
function serveOptions(page: Page) {
  return page.route("http://localhost/**", (route) => {
    const asset = new URL(route.request().url()).pathname.slice(1);
    if (
      !["options.html", "options.css", "options.js", "icons/128.png", "icons/32.png"].includes(
        asset
      )
    )
      return route.abort();
    return route.fulfill({ path: path.resolve(import.meta.dirname, "../dist", asset) });
  });
}

test("settings persist and website access can be granted, refused, and removed", async ({
  page
}) => {
  await serveOptions(page);
  await page.addInitScript(() => {
    // SAFETY: this isolated page fixture owns the chrome stub and settings state.
    const w = window as any;
    const settings: Record<string, boolean> = {};
    let origins: string[] = [];
    const listeners: (() => void)[] = [];
    const event = { addListener: (listener: () => void) => listeners.push(listener) };
    w.settings = settings;
    w.chrome = {
      runtime: {
        getManifest: () => ({ version: "0.1.1" }),
        sendMessage: async () => ({ ok: true })
      },
      storage: {
        local: {
          get: async () => settings,
          set: async (value: Record<string, boolean>) => {
            Object.assign(settings, value);
            listeners.forEach((listener) => listener());
          }
        },
        onChanged: event
      },
      permissions: {
        getAll: async () => ({ origins }),
        request: async (request: { origins: string[] }) => {
          if (request.origins.includes("http://*/*")) return false;
          origins = [...new Set([...origins, ...request.origins])];
          return true;
        },
        remove: async (request: { origins: string[] }) => {
          origins = origins.filter((origin) => !request.origins.includes(origin));
          return true;
        },
        onAdded: event,
        onRemoved: event
      }
    };
  });
  await page.goto("http://localhost/options.html");
  await expect(page.locator("#version")).toHaveText("0.1.1");
  await expect(page.getByLabel("Show the playback box")).toBeChecked();
  await expect(page.getByLabel("Read aloud bubble")).toBeChecked();
  await expect(page.getByLabel("Highlight when I double-copy")).toBeChecked();
  await expect(page.getByLabel("Animate the word highlight")).toBeChecked();
  // Website access comes first and stands out while no website is allowed.
  const headings = await page.locator("h2").allTextContents();
  expect(headings).toEqual(["Website access", "On the page"]);
  await expect(page.locator("#access")).toHaveClass(/needed/);
  await expect(page.locator("#all-sites")).toHaveCSS("animation-name", "pulse");
  await page.getByLabel("Read aloud bubble").uncheck();
  await page.getByLabel("Show the playback box").uncheck();
  await expect
    .poll(() =>
      page.evaluate(() => {
        // SAFETY: settings is installed by this test's init script.
        return (window as any).settings;
      })
    )
    .toEqual({ selectionBubble: false, showPanel: false });
  // The animated highlight defaults on, and turning it off persists.
  await page.getByLabel("Animate the word highlight").uncheck();
  await expect
    .poll(() =>
      page.evaluate(() => {
        // SAFETY: settings is installed by this test's init script.
        return (window as any).settings;
      })
    )
    .toEqual({ selectionBubble: false, showPanel: false, captionAnimation: false });
  await page.getByLabel("Animate the word highlight").check();
  // Turning the bubble on with no website allowed asks for access; refusing keeps it saved.
  await page.getByLabel("Read aloud bubble").check();
  await expect(page.getByRole("status")).toContainText("no website is allowed yet");
  await page.getByLabel("Read aloud bubble").uncheck();
  await page.getByLabel("Website address").fill("example.com/article");
  await page.getByRole("button", { name: "Allow website", exact: true }).click();
  await expect(page.locator("#sites")).toContainText("https://example.com/*");
  // The highlight and the pulse stop once a website is allowed.
  await expect(page.locator("#access")).not.toHaveClass(/needed/);
  await expect(page.locator("#all-sites")).toHaveCSS("animation-name", "none");
  await page.getByRole("button", { name: "Allow all websites…", exact: true }).click();
  await expect(page.getByRole("status")).toContainText("Access not granted");
  await expect(page.locator("#sites li")).toHaveCount(1);
  await page.getByRole("button", { name: "Remove access to https://example.com/*" }).click();
  await expect(page.locator("#sites")).toContainText("No websites allowed yet");
  await expect(page.locator("#access")).toHaveClass(/needed/);
  // The rows were unchecked above, and settings persist: they stay unchecked.
  await expect(page.getByLabel("Read aloud bubble")).not.toBeChecked();
  await expect(page.getByLabel("Show the playback box")).not.toBeChecked();
});

test("the allow-all button does not animate with reduced motion", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await serveOptions(page);
  await page.addInitScript(() => {
    // SAFETY: this isolated page fixture owns the chrome stub.
    const event = { addListener: () => {} };
    (window as any).chrome = {
      runtime: {
        getManifest: () => ({ version: "0.1.1" }),
        sendMessage: async () => ({ ok: true })
      },
      storage: { local: { get: async () => ({}), set: async () => {} }, onChanged: event },
      permissions: {
        getAll: async () => ({ origins: [] }),
        request: async () => false,
        remove: async () => true,
        onAdded: event,
        onRemoved: event
      }
    };
  });
  await page.goto("http://localhost/options.html");
  await expect(page.locator("#access")).toHaveClass(/needed/);
  await expect(page.locator("#all-sites")).toHaveCSS("animation-name", "none");
});
