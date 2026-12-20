// @vitest-environment jsdom

import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { cleanup, render, waitFor } from "@testing-library/svelte";
import { waitForI18nReady } from "#lib/i18n";
import { listeningStore } from "#lib/stores/listening-store.svelte";
import { testConfig } from "#lib/test-fixtures/app-config";
import type { AppConfig } from "#lib/types";
import AppFooter from "../app-footer.svelte";

type EngineResult = "available" | "unavailable" | "error";

interface FooterTestState {
  config: AppConfig | null;
  engineResult: EngineResult;
  checkGate: Promise<void> | null;
}

const { listeners, state, mockInvoke } = vi.hoisted(() => {
  const state: FooterTestState = {
    config: null,
    engineResult: "available",
    checkGate: null
  };
  const mockInvoke = vi.fn(async (cmd: string) => {
    if (cmd === "get_config") return state.config;
    if (cmd === "get_listening") return true;
    if (cmd === "test_tts_engine") {
      if (state.checkGate) await state.checkGate;
      if (state.engineResult === "error") throw new Error("engine unreachable");
      return { success: state.engineResult === "available", message: "" };
    }
    return null;
  });
  return { listeners: new Map<string, (event: { payload: unknown }) => void>(), state, mockInvoke };
});

vi.mock("#lib/services/tauri.js", () => ({ isTauri: true }));

vi.mock("@tauri-apps/api/core", () => ({
  invoke: mockInvoke
}));

vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(async (name: string, callback: (event: { payload: unknown }) => void) => {
    listeners.set(name, callback);
    return () => listeners.delete(name);
  })
}));

function configWithProfile(): AppConfig {
  const config = testConfig();
  config.tts.active_profile_id = "p1";
  config.tts.profiles = [
    {
      id: "p1",
      name: "Reader",
      description: null,
      engine: "kokoro",
      voice: "af_heart",
      voice_label: "Heart",
      speed: 1.0,
      pitch: 1.0,
      effects: { enabled: false, active_effect: "none" },
      post_process: { enabled: false, active_template_id: null },
      engine_options: {}
    }
  ];
  return config;
}

async function mountFooter() {
  const view = render(AppFooter);
  await view.findByRole("button", { name: "Switch profile: Reader" });
  return view;
}

beforeAll(async () => {
  await waitForI18nReady();
});

beforeEach(async () => {
  Element.prototype.scrollIntoView = vi.fn();
  listeners.clear();
  state.config = configWithProfile();
  state.engineResult = "available";
  state.checkGate = null;
  await listeningStore.loadFromBackend();
});

afterEach(async () => {
  cleanup();
  await listeningStore.setListening(true);
});

describe("app-footer", () => {
  it("reports the available engine and keeps the profile trigger flat", async () => {
    const view = await mountFooter();

    await waitFor(() => {
      const status = view.getByRole("status");
      expect(status.getAttribute("title")).toBe("Available");
      expect(status.getAttribute("aria-label")).toBe("Available");
      expect(status.className).toContain("bg-green-500");
    });

    const trigger = view.getByRole("button", { name: "Switch profile: Reader" });
    expect(trigger.classList.contains("button-bevel")).toBe(false);
    expect(trigger.classList.contains("border")).toBe(false);
  });

  it("shows checking while the engine health check is in flight", async () => {
    let releaseCheck!: () => void;
    state.checkGate = new Promise<void>((resolve) => {
      releaseCheck = resolve;
    });

    const view = render(AppFooter);
    await waitFor(() => {
      expect(view.queryByRole("status")).not.toBeNull();
      expect(view.getByRole("status").getAttribute("title")).toBe("Checking...");
    });

    releaseCheck();
    await waitFor(() => {
      expect(view.getByRole("status").getAttribute("title")).toBe("Available");
    });
  });

  it.each([
    ["unavailable", "Unavailable - check configuration"],
    ["error", "Error checking availability"]
  ] as const)("reports %s engine status", async (result, title) => {
    state.engineResult = result;
    const view = await mountFooter();

    await waitFor(() => {
      const status = view.getByRole("status");
      expect(status.getAttribute("title")).toBe(title);
      expect(status.className).toContain("bg-red-500");
    });
  });

  it("reports paused when listening is off", async () => {
    const view = await mountFooter();
    await waitFor(() => {
      expect(view.getByRole("status").getAttribute("title")).toBe("Available");
    });

    await listeningStore.setListening(false);
    await waitFor(() => {
      const status = view.getByRole("status");
      expect(status.getAttribute("title")).toBe("Paused");
      expect(status.className).toContain("bg-muted");
    });
  });
});
