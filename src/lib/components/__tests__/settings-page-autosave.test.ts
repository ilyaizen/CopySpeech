// @vitest-environment jsdom

// Save-ordering tests for Settings in auto-save mode. They live in their own file so that no earlier
// test in the settings suite can change the locale or stored config and hide a lost edit.
import { afterEach, beforeAll, beforeEach, expect, it, vi } from "vite-plus/test";
import { cleanup, fireEvent, render } from "@testing-library/svelte";
import { mockIPC, clearMocks } from "@tauri-apps/api/mocks";
import { invoke } from "@tauri-apps/api/core";
import { setLocale, waitForI18nReady } from "#lib/i18n";
import { testConfig } from "#lib/test-fixtures/app-config";
import { AUTO_SAVE_DEBOUNCE_MS, syncSaveBarOrAutoSave } from "#lib/stores/auto-save.svelte";
import { experimentalReveal } from "#lib/stores/experimental-reveal.svelte";
import type { AppConfig } from "#lib/types";
import SettingsPage from "../settings-page.svelte";
import { tauriService } from "#lib/services/tauri";

let config: AppConfig;
let saved: AppConfig[];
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
  mockIPC(
    (cmd) => {
      if (cmd === "get_config") return structuredClone(config);
      return null;
    },
    { shouldMockEvents: true }
  );
  vi.spyOn(tauriService, "invoke").mockImplementation(invoke);
  vi.stubGlobal(
    "IntersectionObserver",
    class {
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
  // The auto-save debounce is module state. Drop a timer left by this test.
  syncSaveBarOrAutoSave(
    false,
    false,
    async () => {},
    () => {},
    "",
    ""
  );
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

// Pins the stored locale and navigator language before mount, so the save path does not change the
// locale store during the test.
async function pinLocale() {
  vi.spyOn(navigator, "language", "get").mockReturnValue("en-US");
  config.general.locale = "en";
  setLocale("en");
  await waitForI18nReady();
}

// Holds set_config and get_config responses until a test releases them, so the test chooses the
// resolution order. A read returns the backend state at the moment it starts, as the real backend does.
function holdSaves() {
  const held: { cmd: string; release: () => void }[] = [];
  const hold = { active: true };
  mockIPC(
    (cmd, payload) => {
      if (cmd !== "set_config" && cmd !== "get_config") return null;
      if (cmd === "set_config") {
        // SAFETY: this test backend only receives Settings' typed set_config payload.
        const sent = (payload as { newConfig: AppConfig }).newConfig;
        saved.push(JSON.parse(JSON.stringify(sent)));
        config = JSON.parse(JSON.stringify(sent));
      }
      const value = cmd === "get_config" ? structuredClone(config) : null;
      if (!hold.active) return value;
      return new Promise((resolve) => held.push({ cmd, release: () => resolve(value) }));
    },
    { shouldMockEvents: true }
  );
  return {
    // Resolves the oldest held call of this command, then lets the page run to its next await.
    async release(cmd: string) {
      const index = held.findIndex((call) => call.cmd === cmd);
      if (index === -1) throw new Error(`no held ${cmd} call`);
      held.splice(index, 1)[0].release();
      await vi.advanceTimersByTimeAsync(0);
    },
    async releaseAll() {
      hold.active = false;
      while (held.length > 0) {
        held.shift()!.release();
        await vi.advanceTimersByTimeAsync(0);
      }
    }
  };
}

it("saves an edit made while an auto-save is in flight", async () => {
  config.general.experimental_enabled = true;
  config.general.auto_save_profiles = true;
  await pinLocale();
  const view = await mountSettings();
  await unlockExperimental(view);
  const mono = view.getByRole("switch", { name: "Mono font" });
  const streaming = view.container.querySelector<HTMLElement>("#playback-streaming")!;
  vi.useFakeTimers();
  const backend = holdSaves();

  await fireEvent.click(mono);
  await vi.advanceTimersByTimeAsync(AUTO_SAVE_DEBOUNCE_MS);
  expect(saved).toHaveLength(1);
  // The first save is in flight. Another setting changes; only this edit can schedule the next save.
  await fireEvent.click(streaming);
  await backend.releaseAll();
  await vi.advanceTimersByTimeAsync(AUTO_SAVE_DEBOUNCE_MS * 2);
  expect(saved.at(-1)?.playback.streaming_enabled).toBe(false);
  expect(saved.at(-1)?.general.mono_font_enabled).toBe(true);
});

it("does not start a second auto-save until the first save's re-read has finished", async () => {
  config.general.experimental_enabled = true;
  config.general.auto_save_profiles = true;
  await pinLocale();
  const view = await mountSettings();
  await unlockExperimental(view);
  const mono = view.getByRole("switch", { name: "Mono font" });
  const streaming = view.container.querySelector<HTMLElement>("#playback-streaming")!;
  vi.useFakeTimers();
  const backend = holdSaves();

  await fireEvent.click(mono);
  await vi.advanceTimersByTimeAsync(AUTO_SAVE_DEBOUNCE_MS);
  expect(saved).toHaveLength(1);
  await backend.release("set_config");
  // The first save's re-read is held now. The user makes a second edit.
  await fireEvent.click(streaming);
  await vi.advanceTimersByTimeAsync(AUTO_SAVE_DEBOUNCE_MS);
  // The second save waits for the first save's re-read.
  expect(saved).toHaveLength(1);

  // The first re-read resolves last; then the second save runs with the latest form.
  await backend.release("get_config");
  await backend.releaseAll();
  await vi.advanceTimersByTimeAsync(AUTO_SAVE_DEBOUNCE_MS * 2);
  expect(saved).toHaveLength(2);
  expect(saved.at(-1)?.general.mono_font_enabled).toBe(true);
  expect(saved.at(-1)?.playback.streaming_enabled).toBe(false);
  expect(streaming.getAttribute("aria-checked")).toBe("false");
});
