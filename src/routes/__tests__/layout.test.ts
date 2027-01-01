// @vitest-environment jsdom

import { afterEach, beforeAll, beforeEach, expect, it, vi } from "vite-plus/test";
import { cleanup, fireEvent, render } from "@testing-library/svelte";
import { mockIPC, clearMocks } from "@tauri-apps/api/mocks";
import { emit } from "@tauri-apps/api/event";
import { createRawSnippet, tick } from "svelte";
import { invoke } from "@tauri-apps/api/core";
import { waitForI18nReady } from "#lib/i18n";
import { testConfig } from "#lib/test-fixtures/app-config";
import { hideSaveBar, saveBar, showSaveBar } from "#lib/stores/save-bar.svelte";
import { flushAutoSave, syncSaveBarOrAutoSave } from "#lib/stores/auto-save.svelte";
import { tauriService } from "#lib/services/tauri";
import type { AppConfig } from "#lib/types";
import Layout from "../+layout.svelte";

// The shell's startup and footer code reaches for SvelteKit's navigation hooks; the shared test
// setup mocks only goto, so the layout needs afterNavigate as well.
vi.mock("$app/navigation", () => ({ goto: vi.fn(), afterNavigate: vi.fn() }));

let config: AppConfig;
const children = createRawSnippet(() => ({ render: () => "<p>Page</p>" }));

beforeAll(async () => {
  await waitForI18nReady();
});

beforeEach(() => {
  const motion = new EventTarget();
  Object.defineProperty(motion, "matches", { value: false });
  vi.stubGlobal("matchMedia", () => motion);
  config = testConfig();
  mockIPC(
    (cmd) => {
      if (cmd === "get_config") return structuredClone(config);
      if (cmd === "config_exists") return true;
      return null;
    },
    { shouldMockEvents: true }
  );
  vi.spyOn(tauriService, "invoke").mockImplementation(invoke);
  // Lenis sizes the scroller with ResizeObserver, which jsdom lacks; the layout creates it when animations are on.
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    }
  );
});

afterEach(async () => {
  cleanup();
  // Layout teardown awaits history-listener cleanup; let it finish before the IPC mock is cleared.
  await flush();
  clearMocks();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  hideSaveBar();
  flushAutoSave();
  saveBar.isSaving = false;
  document.documentElement.classList.remove("interface-mono");
});

async function flush() {
  await new Promise<void>((resolve) => setTimeout(resolve, 0));
}

async function mountLayout() {
  const view = render(Layout, { props: { children } });
  // The first sync applies the saved font; wait for it so later checks see only re-syncs.
  await vi.waitFor(() => {
    expect(document.documentElement.classList.contains("interface-mono")).toBe(false);
  });
  await flush();
  return view;
}

// Dispatches beforeunload and reports whether any listener called preventDefault.
function unloadPrevented() {
  const event = new Event("beforeunload", { cancelable: true });
  window.dispatchEvent(event);
  return event.defaultPrevented;
}

it("re-syncs the shell from config when the backend broadcasts config-changed", async () => {
  await mountLayout();
  config.general.mono_font_enabled = true;
  await emit("config-changed");
  await vi.waitFor(() => {
    expect(document.documentElement.classList.contains("interface-mono")).toBe(true);
  });
});

it("stops re-syncing on config-changed once the layout unmounts", async () => {
  const view = await mountLayout();
  config.general.mono_font_enabled = true;
  await emit("config-changed");
  await vi.waitFor(() => {
    expect(document.documentElement.classList.contains("interface-mono")).toBe(true);
  });

  view.unmount();
  config.general.mono_font_enabled = false;
  await emit("config-changed");
  await flush();
  await flush();
  // A live listener would have read the new config and removed the class.
  expect(document.documentElement.classList.contains("interface-mono")).toBe(true);
});

it("warns before unload while the save bar shows unsaved edits", async () => {
  await mountLayout();
  expect(unloadPrevented()).toBe(false);

  showSaveBar(
    async () => {},
    () => {},
    "Save",
    "Cancel"
  );
  await tick();
  expect(unloadPrevented()).toBe(true);

  hideSaveBar();
  await tick();
  expect(unloadPrevented()).toBe(false);
});

it("warns before unload while an auto-save edit is still inside its debounce", async () => {
  await mountLayout();
  expect(unloadPrevented()).toBe(false);

  // Auto-save mode hides the save bar; the edit waits out the debounce in the store.
  const onSave = vi.fn(async () => {});
  syncSaveBarOrAutoSave(true, true, onSave, () => {}, "Save", "Cancel");
  expect(saveBar.visible).toBe(false);
  expect(unloadPrevented()).toBe(true);

  // Sending the pending save ends the warning.
  flushAutoSave();
  expect(onSave).toHaveBeenCalledTimes(1);
  expect(unloadPrevented()).toBe(false);
});

it("does not warn before unload while a save is in flight", async () => {
  const view = await mountLayout();
  let finishSave = () => {};
  showSaveBar(
    () =>
      new Promise<void>((resolve) => {
        finishSave = resolve;
      }),
    () => {},
    "Save",
    "Cancel"
  );
  await tick();
  await fireEvent.click(view.getByRole("button", { name: "Save" }));
  await tick();
  expect(saveBar.isSaving).toBe(true);
  expect(unloadPrevented()).toBe(false);

  finishSave();
  await vi.waitFor(() => {
    expect(saveBar.isSaving).toBe(false);
  });
  expect(unloadPrevented()).toBe(true);
});
