// @vitest-environment jsdom

import { afterEach, beforeAll, describe, expect, it, vi } from "vite-plus/test";
import { cleanup, render, waitFor } from "@testing-library/svelte";
import { waitForI18nReady } from "#lib/i18n";
import { testConfig } from "#lib/test-fixtures/app-config";
import UpdateChecker from "../update-checker.svelte";

const { listeners, mockInvoke } = vi.hoisted(() => ({
  listeners: new Map<string, () => void>(),
  mockInvoke: vi.fn()
}));

vi.mock("#lib/services/tauri", () => ({ isTauri: true }));

vi.mock("@tauri-apps/api/core", () => ({
  invoke: mockInvoke
}));

vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(async (name: string, callback: () => void) => {
    listeners.set(name, callback);
    return () => {
      listeners.delete(name);
    };
  })
}));

vi.mock("@tauri-apps/plugin-updater", () => ({ check: vi.fn() }));
vi.mock("@tauri-apps/plugin-process", () => ({ relaunch: vi.fn() }));

beforeAll(async () => {
  await waitForI18nReady();
});

afterEach(() => {
  cleanup();
  listeners.clear();
  mockInvoke.mockReset();
});

function configWith(updateChecksEnabled: boolean) {
  const config = testConfig();
  config.general.update_checks_enabled = updateChecksEnabled;
  return config;
}

describe("footer update checker", () => {
  it("follows the saved update-check setting when config-changed fires", async () => {
    mockInvoke.mockResolvedValueOnce(configWith(false));
    const view = render(UpdateChecker, { props: { autoCheckOnMount: false } });
    const button = await view.findByRole("button");

    // The first read turns the check off.
    await waitFor(() => expect(button.hasAttribute("disabled")).toBe(true));

    // Settings saves update_checks_enabled in place, then the backend emits config-changed.
    mockInvoke.mockResolvedValueOnce(configWith(true));
    await waitFor(() => expect(listeners.has("config-changed")).toBe(true));
    listeners.get("config-changed")?.();

    await waitFor(() => expect(button.hasAttribute("disabled")).toBe(false));
  });
});
