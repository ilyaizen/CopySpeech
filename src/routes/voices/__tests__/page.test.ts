// @vitest-environment jsdom

import { afterEach, beforeAll, beforeEach, expect, it, vi } from "vite-plus/test";
import { cleanup, fireEvent, render } from "@testing-library/svelte";
import { mockIPC, clearMocks } from "@tauri-apps/api/mocks";
import { emit } from "@tauri-apps/api/event";
import { invoke } from "@tauri-apps/api/core";
import { waitForI18nReady } from "#lib/i18n";
import { testConfig } from "#lib/test-fixtures/app-config";
import { saveBar } from "#lib/stores/save-bar.svelte";
import { AUTO_SAVE_DEBOUNCE_MS } from "#lib/stores/auto-save.svelte";
import { tauriService } from "#lib/services/tauri";
import type { AppConfig } from "#lib/types";
import VoicesPage from "../+page.svelte";

// services/tauri reads the Tauri marker once, when it is imported, so the marker must exist first.
vi.hoisted(() => {
  Object.defineProperty(window, "__TAURI_INTERNALS__", {
    value: {},
    configurable: true,
    writable: true
  });
});

// The profile manager is large; the page only needs it to edit the config it binds.
vi.mock("#lib/components/engine/profile-manager.svelte", async () => ({
  default: (await import("./profile-manager-stub.svelte")).default
}));

let config: AppConfig;
let saved: AppConfig[];
let holding = false;
let held: { cmd: string; release: () => void }[] = [];

beforeAll(async () => {
  await waitForI18nReady();
});

beforeEach(() => {
  config = testConfig();
  saved = [];
  holding = false;
  held = [];
  mockIPC(
    (cmd, payload) => {
      if (cmd !== "set_config" && cmd !== "get_config") return null;
      if (cmd === "set_config") {
        // SAFETY: this test backend only receives the page's typed set_config payload.
        const sent = (payload as { newConfig: AppConfig }).newConfig;
        saved.push(JSON.parse(JSON.stringify(sent)));
        config = JSON.parse(JSON.stringify(sent));
      }
      // A read returns the backend as it is when the read starts.
      const value = cmd === "get_config" ? structuredClone(config) : null;
      if (!holding) return value;
      return new Promise((resolve) => held.push({ cmd, release: () => resolve(value) }));
    },
    { shouldMockEvents: true }
  );
  vi.spyOn(tauriService, "invoke").mockImplementation(invoke);
});

afterEach(() => {
  cleanup();
  clearMocks();
  vi.restoreAllMocks();
  vi.useRealTimers();
  saveBar.isSaving = false;
});

async function flushReal() {
  // onMount awaits the initial read and a dynamic import before it registers the listener.
  for (let i = 0; i < 30; i++) await new Promise((resolve) => setTimeout(resolve, 0));
}

// Mounts the page with real timers, then switches to fake timers for the probe.
async function mountVoices() {
  const view = render(VoicesPage);
  await view.findByRole("button", { name: "Toggle streaming" });
  await flushReal();
  vi.useFakeTimers();
  holding = true;
  return {
    view,
    streaming: view.getByRole("button", { name: "Toggle streaming" }),
    mono: view.getByRole("button", { name: "Toggle mono font" })
  };
}

// Resolves the newest held call of this command first, then lets the page run to its next await.
async function releaseNewest(cmd: string) {
  const index = held.map((call) => call.cmd).lastIndexOf(cmd);
  if (index === -1) throw new Error(`no held ${cmd} call`);
  held.splice(index, 1)[0].release();
  await vi.advanceTimersByTimeAsync(0);
}

async function releaseAll() {
  holding = false;
  while (held.length > 0) {
    held.shift()!.release();
    await vi.advanceTimersByTimeAsync(0);
  }
}

it("saves an edit made while an auto-save is in flight", async () => {
  config.general.experimental_enabled = true;
  config.general.auto_save_profiles = true;
  const { streaming, mono } = await mountVoices();

  await fireEvent.click(streaming);
  await vi.advanceTimersByTimeAsync(AUTO_SAVE_DEBOUNCE_MS);
  expect(saved).toHaveLength(1);
  // The first save is in flight. A second setting changes; its save waits for the first.
  await fireEvent.click(mono);
  await vi.advanceTimersByTimeAsync(AUTO_SAVE_DEBOUNCE_MS);
  await releaseAll();
  await vi.advanceTimersByTimeAsync(AUTO_SAVE_DEBOUNCE_MS * 2);
  expect(saved).toHaveLength(2);
  expect(saved.at(-1)?.playback.streaming_enabled).toBe(false);
  expect(saved.at(-1)?.general.mono_font_enabled).toBe(true);
});

it("keeps the page clean after saves that finish out of order", async () => {
  config.general.experimental_enabled = false;
  const { streaming, mono } = await mountVoices();

  await fireEvent.click(streaming);
  expect(saveBar.visible).toBe(true);
  void saveBar.onSave?.();
  await fireEvent.click(mono);
  void saveBar.onSave?.();
  // The second save answers first. The stored copy is the second edit in both cases.
  await releaseNewest("set_config");
  await releaseAll();
  await vi.advanceTimersByTimeAsync(0);
  expect(saved.at(-1)?.playback.streaming_enabled).toBe(false);
  expect(saved.at(-1)?.general.mono_font_enabled).toBe(true);
  expect(saveBar.visible).toBe(false);
});

it("keeps an edit typed while a background reload is in flight", async () => {
  config.general.experimental_enabled = false;
  const { view, streaming } = await mountVoices();
  expect(streaming.getAttribute("aria-pressed")).toBe("true");

  // Another window saved: the page reloads in the background. Nothing is dirty yet.
  await emit("config-changed");
  // Event delivery and the re-read both run on timers; advance until the read is held.
  for (let i = 0; i < 20 && held.length === 0; i++) await vi.advanceTimersByTimeAsync(10);
  expect(held.map((call) => call.cmd)).toEqual(["get_config"]);
  // The user turns streaming off while the reload is in flight.
  await fireEvent.click(streaming);
  await releaseAll();
  await vi.advanceTimersByTimeAsync(0);
  expect(view.getByRole("button", { name: "Toggle streaming" }).getAttribute("aria-pressed")).toBe(
    "false"
  );
  expect(saveBar.visible).toBe(true);
});
