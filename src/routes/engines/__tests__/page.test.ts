// @vitest-environment jsdom

import { afterEach, beforeAll, beforeEach, expect, it, vi } from "vite-plus/test";
import { cleanup, fireEvent, render } from "@testing-library/svelte";
import { mockIPC, clearMocks } from "@tauri-apps/api/mocks";
import { tick } from "svelte";
import { invoke } from "@tauri-apps/api/core";
import { waitForI18nReady } from "#lib/i18n";
import { testConfig } from "#lib/test-fixtures/app-config";
import { saveBar } from "#lib/stores/save-bar.svelte";
import { tauriService } from "#lib/services/tauri";
import type { AppConfig } from "#lib/types";
import EnginesPage from "../+page.svelte";

// The engine form is heavy; the page only needs it to edit the config it binds.
vi.mock("#lib/components/engine/engine-setup.svelte", async () => ({
  default: (await import("./engine-setup-stub.svelte")).default
}));

let config: AppConfig;
let saved: AppConfig[];

// Lets pending IPC replies and Svelte updates settle; the engines tests use real timers.
async function flushReal() {
  for (let i = 0; i < 5; i++) await new Promise((resolve) => setTimeout(resolve, 0));
}

beforeAll(async () => {
  await waitForI18nReady();
});

beforeEach(() => {
  config = testConfig();
  saved = [];
  vi.spyOn(tauriService, "invoke").mockImplementation(invoke);
});

afterEach(() => {
  cleanup();
  clearMocks();
  vi.restoreAllMocks();
  saveBar.isSaving = false;
});

it("keeps an edit made while Save is in flight unsaved", async () => {
  let releaseFirstSave: () => void = () => {};
  mockIPC(
    (cmd, payload) => {
      if (cmd === "get_config") return structuredClone(config);
      if (cmd === "get_env_key_sources") return {};
      if (cmd === "set_config") {
        // SAFETY: this test backend only receives the page's typed set_config payload.
        saved.push(JSON.parse(JSON.stringify((payload as { newConfig: AppConfig }).newConfig)));
        // Only the first save is held; the later one completes at once.
        if (saved.length === 1)
          return new Promise((resolve) => (releaseFirstSave = () => resolve(null)));
      }
      return null;
    },
    { shouldMockEvents: true }
  );
  const view = render(EnginesPage);
  const toggle = await view.findByRole("button", { name: "Toggle streaming" });

  await fireEvent.click(toggle);
  expect(saveBar.visible).toBe(true);
  void saveBar.onSave?.();
  await tick();
  expect(saved).toHaveLength(1);

  // The user flips the toggle again while the first save is still in flight.
  await fireEvent.click(toggle);
  releaseFirstSave();

  // The first save stored streaming off; the form shows on, so the page must still show unsaved changes.
  await vi.waitFor(() => {
    expect(saveBar.visible).toBe(true);
  });
  await saveBar.onSave?.();
  expect(saved).toHaveLength(2);
  expect(saved.at(-1)?.playback.streaming_enabled).toBe(true);
});

it("clears the save bar when an older save answers after a newer one", async () => {
  const held: { release: () => void }[] = [];
  mockIPC(
    (cmd, payload) => {
      if (cmd === "get_config") return structuredClone(config);
      if (cmd === "get_env_key_sources") return {};
      if (cmd === "set_config") {
        // SAFETY: this test backend only receives the page's typed set_config payload.
        saved.push(JSON.parse(JSON.stringify((payload as { newConfig: AppConfig }).newConfig)));
        return new Promise((resolve) => held.push({ release: () => resolve(null) }));
      }
      return null;
    },
    { shouldMockEvents: true }
  );
  const view = render(EnginesPage);
  const toggle = await view.findByRole("button", { name: "Toggle streaming" });
  const monoToggle = view.getByRole("button", { name: "Toggle mono font" });

  // Save 1 is sent. A second edit (mono font) is saved while save 1 is still in flight.
  await fireEvent.click(toggle);
  const first = saveBar.onSave?.();
  await fireEvent.click(monoToggle);
  const second = saveBar.onSave?.();
  await flushReal();

  // Answer the newest request first, then the older one, whenever each is in flight.
  while (held.length > 0) {
    held.pop()!.release();
    await flushReal();
  }
  await Promise.allSettled([first, second]);
  await flushReal();

  // Disk and form both hold the last edit, so nothing is unsaved.
  expect(saved.at(-1)?.general.mono_font_enabled).toBe(true);
  expect(saveBar.visible).toBe(false);
});
