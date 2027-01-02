// @vitest-environment jsdom

import { afterEach, beforeAll, beforeEach, expect, it, vi } from "vite-plus/test";
import { cleanup, fireEvent, render, waitFor, within } from "@testing-library/svelte";
import { mockIPC, clearMocks } from "@tauri-apps/api/mocks";
import { tick } from "svelte";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { setLocale, waitForI18nReady } from "#lib/i18n";
import { testConfig } from "#lib/test-fixtures/app-config";
import { saveBar } from "#lib/stores/save-bar.svelte";
import { AUTO_SAVE_DEBOUNCE_MS } from "#lib/stores/auto-save.svelte";
import { experimentalReveal } from "#lib/stores/experimental-reveal.svelte";
import type { AppConfig } from "#lib/types";
import SettingsPage from "../settings-page.svelte";
import { tauriService } from "#lib/services/tauri";
import * as externalLink from "#lib/utils/external-link";

let config: AppConfig;
let saved: AppConfig[];
let hotkeyError: string | null;
let intersect: IntersectionObserverCallback;
const scrollIntoView = vi.fn();

beforeAll(async () => {
  await waitForI18nReady();
});

beforeEach(() => {
  const motion = new EventTarget();
  Object.defineProperty(motion, "matches", { value: false });
  vi.stubGlobal("matchMedia", () => motion);
  config = testConfig();
  saved = [];
  hotkeyError = null;
  mockIPC(
    (cmd, payload) => {
      if (cmd === "get_config") return structuredClone(config);
      if (cmd === "get_hotkey_error") return hotkeyError;
      if (cmd === "set_config") {
        // SAFETY: this test backend only receives Settings' typed set_config payload.
        saved.push(JSON.parse(JSON.stringify((payload as { newConfig: AppConfig }).newConfig)));
        // The real backend persists what it received, so later reads return it.
        config = JSON.parse(JSON.stringify(saved.at(-1)));
      }
      if (cmd === "reset_config") config = testConfig();
      return null;
    },
    { shouldMockEvents: true }
  );
  vi.spyOn(tauriService, "invoke").mockImplementation(invoke);
  vi.stubGlobal(
    "IntersectionObserver",
    class {
      constructor(callback: IntersectionObserverCallback) {
        intersect = callback;
      }
      observe() {}
      unobserve() {}
      disconnect() {}
      takeRecords() {
        return [];
      }
    }
  );
  Object.defineProperty(HTMLElement.prototype, "scrollIntoView", {
    configurable: true,
    value: scrollIntoView
  });
  vi.spyOn(navigator, "userAgent", "get").mockReturnValue(
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64)"
  );
});

afterEach(() => {
  cleanup();
  clearMocks();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
  scrollIntoView.mockClear();
  document.documentElement.classList.remove("interface-mono");
  experimentalReveal.reset();
  localStorage.removeItem("copyspeech-experimental-unlocked");
});

async function mountSettings() {
  const view = render(SettingsPage);
  await view.findByRole("navigation");
  return view;
}

async function unlockExperimental(view: Awaited<ReturnType<typeof mountSettings>>) {
  const info = view.getByRole("button", { name: "Sanitization, More info" });
  for (let click = 0; click < 7; click += 1) await fireEvent.click(info);
}

it("shows System alongside explicit languages and saves both separately", async () => {
  config.general.locale = "en";
  vi.spyOn(navigator, "language", "get").mockReturnValue("he-IL");
  const view = await mountSettings();
  const select = view.container.querySelector("#language");
  if (!(select instanceof HTMLSelectElement)) throw new Error("Language selector missing");
  expect(select.options[0].textContent).toBe("System");
  expect(select.options[0].value).toBe("");
  expect(select.value).toBe("en");

  await fireEvent.change(select, { target: { value: "" } });
  expect(select.value).toBe("");
  await saveBar.onSave?.();
  expect(saved.at(-1)?.general.locale).toBe("");

  await fireEvent.change(select, { target: { value: "en" } });
  await saveBar.onSave?.();
  expect(saved.at(-1)?.general.locale).toBe("en");
});

it("uses the shared app scroller for sidebar navigation and keeps cloned provider links clickable", async () => {
  const scrollTo = vi.fn();
  const resize = vi.fn();
  const view = render(SettingsPage, {
    context: new Map([["app-lenis", () => ({ scrollTo, dimensions: { resize } })]])
  });
  const nav = await view.findByRole("navigation");
  const misc = within(nav).getByRole("button", { name: "About" });
  await fireEvent.click(misc);
  expect(misc.getAttribute("aria-current")).toBe("location");
  expect(resize).toHaveBeenCalled();
  expect(scrollTo).toHaveBeenCalledWith(view.container.querySelector("#about"));
  expect(scrollIntoView).not.toHaveBeenCalled();

  const clone = view.container.querySelector('ul[aria-hidden="true"] a[tabindex="-1"]');
  if (!(clone instanceof HTMLAnchorElement)) throw new Error("Cloned provider link missing");
  const openExternal = vi.spyOn(externalLink, "openExternal").mockResolvedValue();
  await fireEvent.click(clone);
  expect(openExternal).toHaveBeenCalledWith(clone.href);
});

it("keeps the interface font unchanged until Save, then applies it", async () => {
  config.general.experimental_enabled = true;
  const view = await mountSettings();
  await unlockExperimental(view);
  const mono = view.getByRole("switch", { name: "Mono font" });
  await fireEvent.click(mono);
  expect(document.documentElement.classList.contains("interface-mono")).toBe(false);
  await saveBar.onSave?.();
  expect(saved.at(-1)?.general.mono_font_enabled).toBe(true);
  expect(document.documentElement.classList.contains("interface-mono")).toBe(true);
});

it("keeps a hotkey registration failure visible after Save", async () => {
  hotkeyError = "Failed to register shortcut 'Win+Shift+A': taken by another app";
  config.general.experimental_enabled = true;
  const view = await mountSettings();
  await unlockExperimental(view);
  await fireEvent.click(view.getByRole("switch", { name: "Mono font" }));
  await saveBar.onSave?.();
  await tick();
  expect(saved.length).toBe(1);
  // Without the fix, "Settings saved" replaces the error in the one-message status line.
  expect(view.queryByText("Settings saved")).toBeNull();
  expect(view.getByText(/Hotkey registration failed/)).toBeTruthy();
});

it("renders the save status outside the scrolled settings column", async () => {
  hotkeyError = "Failed to register shortcut 'Win+Shift+A': taken by another app";
  config.general.experimental_enabled = true;
  const view = await mountSettings();
  await unlockExperimental(view);
  await fireEvent.click(view.getByRole("switch", { name: "Mono font" }));
  await saveBar.onSave?.();
  await tick();
  const message = view.getByText(/Hotkey registration failed/);
  expect(message.getAttribute("role")).toBe("alert");
  // Inside the column the message would scroll away with the content. Sticky placement is a
  // layout property jsdom does not compute, so only the DOM location is asserted here.
  expect(view.container.querySelector("#general")?.contains(message)).toBe(false);
});

it("shows the shortcut and the reason for a hotkey failure without the Rust debug dump", async () => {
  hotkeyError =
    "Failed to register shortcut 'Ctrl+Shift+G': HotKey already registered: HotKey { mods: Modifiers(CONTROL | SHIFT), key: KeyG, id: 34078745 }";
  const view = await mountSettings();
  const message = await waitFor(() => view.getByText(/Hotkey registration failed/));
  expect(message.textContent).toBe(
    "Hotkey registration failed: Failed to register shortcut 'Ctrl+Shift+G': HotKey already registered"
  );
});

it("shows Settings saved when the hotkey registered", async () => {
  hotkeyError = null;
  config.general.experimental_enabled = true;
  const view = await mountSettings();
  await unlockExperimental(view);
  await fireEvent.click(view.getByRole("switch", { name: "Mono font" }));
  await saveBar.onSave?.();
  await tick();
  expect(view.getByText("Settings saved")).toBeTruthy();
});

it("sends the backend's stored copy on the next Save, not the copy it first sent", async () => {
  config.general.experimental_enabled = true;
  const view = await mountSettings();
  await unlockExperimental(view);
  mockIPC(
    (cmd, payload) => {
      if (cmd === "get_config") return structuredClone(config);
      if (cmd === "get_hotkey_error") return null;
      if (cmd === "set_config") {
        // SAFETY: this test backend only receives Settings' typed set_config payload.
        const sent = (payload as { newConfig: AppConfig }).newConfig;
        saved.push(JSON.parse(JSON.stringify(sent)));
        // The backend normalizes fields, so the stored copy can differ from what was sent.
        const last = saved.at(-1);
        if (!last) throw new Error("set_config was not recorded");
        config = { ...structuredClone(last), hotkey: { ...last.hotkey, shortcut: "Ctrl+Alt+Z" } };
      }
      return null;
    },
    { shouldMockEvents: true }
  );
  const mono = view.getByRole("switch", { name: "Mono font" });
  await fireEvent.click(mono);
  await saveBar.onSave?.();
  await fireEvent.click(mono);
  await saveBar.onSave?.();
  // Without adopting the stored copy, the second Save would still carry the shortcut that was sent.
  expect(saved.length).toBe(2);
  expect(saved.at(-1)?.hotkey.shortcut).toBe("Ctrl+Alt+Z");
});

it("applies the font that was saved, not an edit made while Save was in flight", async () => {
  config.general.experimental_enabled = true;
  const view = await mountSettings();
  await unlockExperimental(view);
  const mono = view.getByRole("switch", { name: "Mono font" });
  let editDuringSave = true;
  mockIPC(
    (cmd, payload) => {
      if (cmd === "get_config") return structuredClone(config);
      if (cmd === "get_hotkey_error") return null;
      if (cmd === "set_config") {
        // SAFETY: this test backend only receives Settings' typed set_config payload.
        const sent = (payload as { newConfig: AppConfig }).newConfig;
        saved.push(JSON.parse(JSON.stringify(sent)));
        config = JSON.parse(JSON.stringify(sent));
        // The user flips the font back while the backend is still saving.
        if (editDuringSave) {
          editDuringSave = false;
          void fireEvent.click(mono);
        }
      }
      return null;
    },
    { shouldMockEvents: true }
  );
  await fireEvent.click(mono);
  await saveBar.onSave?.();
  expect(saved.at(-1)?.general.mono_font_enabled).toBe(true);
  expect(document.documentElement.classList.contains("interface-mono")).toBe(true);
});

it("keeps an edit unsaved when the re-read after Save fails", async () => {
  config.general.experimental_enabled = true;
  const view = await mountSettings();
  await unlockExperimental(view);
  const mono = view.getByRole("switch", { name: "Mono font" });
  let rereadFails = false;
  let editDuringSave = true;
  mockIPC(
    (cmd, payload) => {
      if (cmd === "get_config") {
        if (rereadFails) throw new Error("get_config failed");
        return structuredClone(config);
      }
      if (cmd === "get_hotkey_error") return null;
      if (cmd === "set_config") {
        // SAFETY: this test backend only receives Settings' typed set_config payload.
        const sent = (payload as { newConfig: AppConfig }).newConfig;
        saved.push(JSON.parse(JSON.stringify(sent)));
        config = JSON.parse(JSON.stringify(sent));
        rereadFails = true;
        // The user flips the font back while the backend is still saving.
        if (editDuringSave) {
          editDuringSave = false;
          void fireEvent.click(mono);
        }
      }
      return null;
    },
    { shouldMockEvents: true }
  );
  await fireEvent.click(mono);
  await saveBar.onSave?.();
  await tick();
  expect(saved.at(-1)?.general.mono_font_enabled).toBe(true);
  // The edit (font off) was never sent, so it must still count as unsaved.
  expect(saveBar.visible).toBe(true);
  await saveBar.onSave?.();
  expect(saved.at(-1)?.general.mono_font_enabled).toBe(false);
});

it("emits config-changed and applies the locale after Reset to defaults", async () => {
  // Every shell listener (layout, header, footer, stores) subscribes to config-changed.
  const shellListener = vi.fn();
  const unlisten = await listen("config-changed", shellListener);
  try {
    const view = render(SettingsPage);
    await view.findByRole("navigation");
    await fireEvent.click(view.getByRole("button", { name: "Reset" }));
    // Find the English labels first: switching the locale is asynchronous, so querying after it races.
    const confirm = await view.findByRole("button", { name: "Reset & Restart Setup" });
    setLocale("he");
    await fireEvent.click(confirm);
    await waitFor(() => expect(shellListener).toHaveBeenCalled());
    // The default config is English; the page must apply it without a reload.
    expect(document.documentElement.lang).toBe("en");
  } finally {
    unlisten();
    // Later tests share the i18n store, so restore English even when this test fails.
    setLocale("en");
  }
});

it("scrolls instantly from the sidebar when reduced motion is enabled", async () => {
  const motion = new EventTarget();
  Object.defineProperty(motion, "matches", { value: true });
  vi.stubGlobal("matchMedia", () => motion);
  const view = await mountSettings();
  await fireEvent.click(
    within(view.getByRole("navigation")).getByRole("button", { name: "About" })
  );
  expect(scrollIntoView).toHaveBeenCalledWith({ behavior: "instant", block: "start" });
});

it("keeps hidden-start and close-to-tray preferences but disables them without a tray", async () => {
  config.general.show_tray_icon = true;
  config.general.start_minimized = true;
  config.general.close_behavior = "minimize-to-tray";
  const view = await mountSettings();
  const showTray = view.getByRole("switch", { name: "Show Tray Icon" });
  const startInTray = view.getByRole("switch", { name: "Start in Tray" });
  const closeToTray = view.getByRole("switch", { name: "Close to Tray" });
  await fireEvent.click(showTray);
  expect(startInTray.hasAttribute("disabled")).toBe(true);
  expect(closeToTray.hasAttribute("disabled")).toBe(true);
  expect(startInTray.getAttribute("aria-checked")).toBe("true");
  expect(closeToTray.getAttribute("aria-checked")).toBe("true");
  await fireEvent.click(showTray);
  expect(startInTray.hasAttribute("disabled")).toBe(false);
  expect(closeToTray.hasAttribute("disabled")).toBe(false);
});

it("gates experimental features and detail sections while preserving legacy preferences", async () => {
  config.history.enabled = true;
  config.post_process.enabled = true;
  config.playback.duck.enabled = true;
  config.hud.enabled = true;
  config.hotkey.enabled = true;
  const view = await mountSettings();
  const nav = within(view.getByRole("navigation"));
  expect(nav.getAllByRole("button").map((button) => button.textContent?.trim())).toEqual([
    "General",
    "Playback",
    "Advanced",
    "About"
  ]);
  expect(view.container.querySelector("#advanced #playback-streaming")).toBeNull();
  expect(view.container.querySelector("#advanced #mono-font")).toBeNull();
  expect(view.container.querySelector("#advanced #caption-animation")).toBeNull();
  expect(view.container.querySelector("#advanced #duck-level")).toBeNull();
  expect(view.container.querySelector("#advanced #markdown-enabled")).toBeNull();
  expect(view.container.querySelector("#advanced #tts-normalization-enabled")).toBeNull();
  expect(view.container.querySelector("#history")).toBeNull();
  expect(view.container.querySelector("#postProcess")).toBeNull();
  expect(view.container.querySelector("#hud-enabled")).toBeNull();
  expect(view.container.querySelector("#hotkey-enabled")).toBeNull();
  expect(view.container.querySelector("#auto-save-profiles")).toBeNull();

  expect(view.queryByRole("switch", { name: "Experimental Features (Alpha)" })).toBeNull();
  const info = view.getByRole("button", { name: "Sanitization, More info" });
  for (let click = 0; click < 7; click += 1) await fireEvent.click(info);
  const experimental = view.getByRole("switch", { name: "Experimental Features (Alpha)" });
  await fireEvent.click(experimental);
  const hotkey = view.container.querySelector("#hotkey-enabled")!;
  expect(hotkey.getAttribute("aria-checked")).toBe("true");
  expect(view.container.querySelector("#hotkey-input")).not.toBeNull();
  expect(view.container.querySelectorAll("#history-enabled")).toHaveLength(1);
  expect(view.container.querySelectorAll("#post-process-enabled")).toHaveLength(1);
  expect(view.container.querySelector("#hud-position")).not.toBeNull();
  const advanced = view.container.querySelector("#advanced");
  if (!(advanced instanceof HTMLElement)) throw new Error("Advanced section missing");
  expect(advanced.querySelector("#playback-streaming")).not.toBeNull();
  expect(advanced.querySelector("#mono-font")).not.toBeNull();
  expect(advanced.querySelector("#caption-animation")).not.toBeNull();
  expect(advanced.querySelector("#duck-level")).not.toBeNull();
  expect(advanced.querySelector("#markdown-enabled")).not.toBeNull();
  expect(advanced.querySelector("#tts-normalization-enabled")).not.toBeNull();
  expect(within(advanced).getByRole("heading", { name: "Browser Companion" })).toBeTruthy();
  expect(view.container.querySelector("#history")).not.toBeNull();
  expect(view.container.querySelector("#postProcess textarea")).not.toBeNull();

  await fireEvent.click(nav.getByRole("button", { name: "History" }));
  await fireEvent.click(view.container.querySelector("#history-enabled")!);
  await tick();
  expect(nav.queryByRole("button", { name: "History" })).toBeNull();
  expect(nav.getByRole("button", { name: "Advanced" }).getAttribute("aria-current")).toBe(
    "location"
  );
  expect(document.activeElement?.id).toBe("advanced");

  await fireEvent.click(experimental);
  expect(view.container.querySelector("#postProcess")).toBeNull();
  expect(view.container.querySelector("#hotkey-enabled")).toBeNull();
  await fireEvent.click(experimental);
  expect(view.container.querySelector("#postProcess")).not.toBeNull();
});

it("keeps the Duck toggle in Playback on Windows and Linux and moves the duck level into Alpha", async () => {
  vi.spyOn(navigator, "userAgent", "get").mockReturnValue("Mozilla/5.0 (Windows NT 10.0)");
  config.general.experimental_enabled = false;
  config.playback.duck.enabled = true;
  const winView = await mountSettings();
  expect(winView.container.querySelector("#playback #playback-duck")).not.toBeNull();
  expect(winView.container.querySelector("#duck-level")).toBeNull();
  expect(winView.container.querySelector("#advanced #playback-duck")).toBeNull();
  winView.unmount();

  vi.spyOn(navigator, "userAgent", "get").mockReturnValue("Mozilla/5.0 (X11; Linux x86_64)");
  const linuxView = await mountSettings();
  expect(linuxView.container.querySelector("#playback #playback-duck")).not.toBeNull();
  expect(linuxView.container.querySelector("#duck-level")).toBeNull();
  linuxView.unmount();

  vi.spyOn(navigator, "userAgent", "get").mockReturnValue("Mozilla/5.0 (Macintosh)");
  config.general.experimental_enabled = true;
  const macView = await mountSettings();
  await unlockExperimental(macView);
  expect(macView.container.querySelector("#playback-duck")).toBeNull();
  expect(macView.container.querySelector("#advanced #duck-level")).not.toBeNull();
  await fireEvent.click(macView.container.querySelector("#playback-streaming")!);
  await saveBar.onSave?.();
  expect(saved[0].playback.duck.enabled).toBe(true);
});

it("shows Animate Captions in the Alpha block, not in Appearance, independent of Animations", async () => {
  config.general.experimental_enabled = true;
  config.playback.caption_animation = true;
  const view = await mountSettings();
  await unlockExperimental(view);
  const captions = view.getByRole("switch", { name: "Animate Captions" });
  const advanced = view.container.querySelector("#advanced");
  if (!(advanced instanceof HTMLElement)) throw new Error("Advanced section missing");
  expect(advanced.contains(captions)).toBe(true);
  expect(view.container.querySelector("#general #caption-animation")).toBeNull();
  await fireEvent.click(view.getByRole("switch", { name: "Animations" }));
  expect(view.getByRole("switch", { name: "Animate Captions" })).toBeTruthy();
});

it("places the Mono font toggle below Animate Captions in the Alpha block", async () => {
  config.general.experimental_enabled = true;
  config.general.animations_enabled = true;
  config.playback.caption_animation = true;
  const view = await mountSettings();
  await unlockExperimental(view);
  const captions = view.getByRole("switch", { name: "Animate Captions" });
  const mono = view.getByRole("switch", { name: "Mono font" });
  expect(captions.compareDocumentPosition(mono) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(mono.getAttribute("aria-checked")).toBe("false");
});

it("serializes only valid retrigger values through Save and restores changes on Cancel", async () => {
  const view = await mountSettings();
  const select = view.container.querySelector<HTMLSelectElement>("#retrigger-mode")!;
  expect(Array.from(select.options, (option) => option.value)).toEqual(["interrupt", "queue"]);
  await fireEvent.change(select, { target: { value: "queue" } });
  expect(saveBar.visible).toBe(true);
  saveBar.onCancel?.();
  await tick();
  expect(select.value).toBe("interrupt");
  expect(saveBar.visible).toBe(false);
  await fireEvent.change(select, { target: { value: "queue" } });
  await saveBar.onSave?.();
  expect(saved.at(-1)?.playback.on_retrigger).toBe("queue");
});

it("auto-saves only when Experimental is enabled and keeps legacy opt-in preferences", async () => {
  config.general.auto_save_profiles = true;
  config.general.experimental_enabled = false;
  config.history.enabled = true;
  config.post_process.enabled = true;
  config.playback.duck.enabled = true;
  const view = await mountSettings();
  vi.useFakeTimers();

  await fireEvent.click(view.container.querySelector("#animations")!);
  await vi.advanceTimersByTimeAsync(AUTO_SAVE_DEBOUNCE_MS);
  expect(saved).toHaveLength(0);
  expect(saveBar.visible).toBe(true);

  const info = view.getByRole("button", { name: "Sanitization, More info" });
  for (let click = 0; click < 7; click += 1) await fireEvent.click(info);
  await fireEvent.click(view.container.querySelector("#experimental-enabled")!);
  expect(saveBar.visible).toBe(false);
  await vi.advanceTimersByTimeAsync(AUTO_SAVE_DEBOUNCE_MS);
  expect(saved).toHaveLength(1);
  expect(saved[0].general.animations_enabled).toBe(false);
  expect(saved[0].general.experimental_enabled).toBe(true);
  expect(saved[0].history.enabled).toBe(true);
  expect(saved[0].post_process.enabled).toBe(true);
  expect(saved[0].playback.duck.enabled).toBe(true);
});

it("activates the short final section at the bottom of the layout scroll container", async () => {
  const view = await mountSettings();
  // The app's scroller is the layout <main>; the page itself no longer renders a second one.
  const scroller = view.container;
  scroller.style.overflowY = "auto";
  Object.defineProperties(scroller, {
    scrollHeight: { configurable: true, value: 1200 },
    clientHeight: { configurable: true, value: 400 },
    scrollTop: { configurable: true, writable: true, value: 800 }
  });
  await fireEvent.scroll(scroller);
  const misc = within(view.getByRole("navigation")).getByRole("button", { name: "About" });
  expect(misc.getAttribute("aria-current")).toBe("location");
  // SAFETY: only isIntersecting and target are read by this observer callback.
  intersect(
    [
      {
        isIntersecting: true,
        target: view.container.querySelector("#advanced")!
      } as IntersectionObserverEntry
    ],
    {} as IntersectionObserver
  );
  await tick();
  expect(misc.getAttribute("aria-current")).toBe("location");
});

it("saves in place without reloading the window", async () => {
  const original = Object.getOwnPropertyDescriptor(window, "location");
  const reload = vi.fn();
  // jsdom makes location.reload non-configurable, so the whole location object is swapped out.
  Object.defineProperty(window, "location", {
    configurable: true,
    value: { href: window.location.href, pathname: window.location.pathname, reload }
  });
  try {
    config.general.experimental_enabled = true;
    const view = await mountSettings();
    await unlockExperimental(view);
    await fireEvent.click(view.getByRole("switch", { name: "Mono font" }));
    await saveBar.onSave?.();
    await tick();
    expect(saved.length).toBe(1);
    expect(reload).not.toHaveBeenCalled();
  } finally {
    if (original) Object.defineProperty(window, "location", original);
  }
});

it("reveals the Experimental section on the seventh Sanitization info click and hides it after seven more", async () => {
  const view = await mountSettings();
  const info = view.getByRole("button", { name: "Sanitization, More info" });
  for (let click = 0; click < 6; click += 1) await fireEvent.click(info);
  expect(view.container.querySelector("#experimental-enabled")).toBeNull();
  await fireEvent.click(info);
  expect(view.container.querySelector("#experimental-enabled")?.getAttribute("aria-checked")).toBe(
    "false"
  );
  expect(localStorage.getItem("copyspeech-experimental-unlocked")).toBe("true");
  for (let click = 0; click < 7; click += 1) await fireEvent.click(info);
  expect(view.container.querySelector("#experimental-enabled")).toBeNull();
  expect(localStorage.getItem("copyspeech-experimental-unlocked")).toBeNull();
});

it("hides the Experimental section when Alpha is on in the config but not unlocked", async () => {
  config.general.experimental_enabled = true;
  const view = await mountSettings();
  expect(view.container.querySelector("#experimental-enabled")).toBeNull();
  expect(view.queryByRole("switch", { name: "Mono font" })).toBeNull();
  const info = view.getByRole("button", { name: "Sanitization, More info" });
  for (let click = 0; click < 7; click += 1) await fireEvent.click(info);
  expect(view.container.querySelector("#experimental-enabled")?.getAttribute("aria-checked")).toBe(
    "true"
  );
  expect(view.queryByRole("switch", { name: "Mono font" })).not.toBeNull();
});
