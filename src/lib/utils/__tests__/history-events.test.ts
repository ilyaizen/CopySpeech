import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { listen } from "@tauri-apps/api/event";
import { historyStore } from "#lib/stores/history-store.svelte";
import { invoke } from "#lib/services/tauri";
import { startHistoryEventListeners, stopHistoryEventListeners } from "../history-events";

const { live, ipc, config } = vi.hoisted(() => {
  let open = () => {};
  const done = new Promise<void>((resolve) => (open = resolve));
  return {
    live: new Map<string, Set<() => void>>(),
    ipc: { done, open: () => open() },
    // The settings the mocked `get_config` returns.
    config: { general: { experimental_enabled: true }, history: { enabled: false } }
  };
});
vi.mock("#lib/stores/history-store.svelte", () => ({ historyStore: { refresh: vi.fn() } }));
vi.mock("#lib/services/tauri", () => ({
  invoke: vi.fn(async () => structuredClone(config))
}));
vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(async (name: string, callback: () => void) => {
    await ipc.done;
    const set = live.get(name) ?? new Set();
    live.set(name, set.add(callback));
    return () => set.delete(callback);
  })
}));

it("keeps one listener per event when HMR stops and restarts it mid-start", async () => {
  vi.stubGlobal("window", { __TAURI_INTERNALS__: {} });

  // HMR destroys the layout while its start awaits `listen`, then mounts a new one.
  const first = startHistoryEventListeners();
  await vi.waitFor(() => expect(listen).toHaveBeenCalled());
  const stop = stopHistoryEventListeners();
  const second = startHistoryEventListeners();
  ipc.open();
  await Promise.all([first, stop, second]);

  expect(live.get("speak-request")?.size).toBe(1);
  expect(live.get("history-updated")?.size).toBe(1);

  await stopHistoryEventListeners();
  expect(live.get("speak-request")?.size).toBe(0);
  expect(live.get("history-updated")?.size).toBe(0);
});

describe("history refresh on speak-request", () => {
  beforeEach(() => {
    vi.stubGlobal("window", { __TAURI_INTERNALS__: {} });
    ipc.open();
    config.general.experimental_enabled = true;
    config.history.enabled = false;
    vi.useFakeTimers();
  });

  afterEach(async () => {
    await stopHistoryEventListeners();
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.clearAllMocks();
  });

  /** Wait for the most recent `get_config` read to settle, so the gate it sets is in place. */
  async function awaitGateRead() {
    await Promise.allSettled([vi.mocked(invoke).mock.results.at(-1)?.value]);
  }

  /** Fire one speak-request and let its 100 ms refresh timer run. */
  async function speakRequest() {
    await awaitGateRead();
    for (const callback of live.get("speak-request") ?? []) callback();
    await vi.advanceTimersByTimeAsync(200);
  }

  it("skips the full-list refresh on speak-request while history is off", async () => {
    await startHistoryEventListeners();

    await speakRequest();

    expect(historyStore.refresh).not.toHaveBeenCalled();
  });

  it("refreshes on speak-request while history is on", async () => {
    config.history.enabled = true;
    await startHistoryEventListeners();

    await speakRequest();

    expect(historyStore.refresh).toHaveBeenCalledTimes(1);
  });

  it("follows a history toggle made mid-session through config-changed", async () => {
    await startHistoryEventListeners();
    await speakRequest();
    expect(historyStore.refresh).not.toHaveBeenCalled();

    config.history.enabled = true;
    for (const callback of live.get("config-changed") ?? []) callback();
    await speakRequest();
    expect(historyStore.refresh).toHaveBeenCalledTimes(1);

    config.history.enabled = false;
    for (const callback of live.get("config-changed") ?? []) callback();
    await speakRequest();
    expect(historyStore.refresh).toHaveBeenCalledTimes(1);
  });

  it("keeps history off when Experimental is off, as the backend does", async () => {
    config.general.experimental_enabled = false;
    config.history.enabled = true;
    await startHistoryEventListeners();

    await speakRequest();

    expect(historyStore.refresh).not.toHaveBeenCalled();
  });

  it("still refreshes on history-updated while history is off", async () => {
    await startHistoryEventListeners();

    for (const callback of live.get("history-updated") ?? []) callback();

    expect(historyStore.refresh).toHaveBeenCalledTimes(1);
  });

  it("refreshes on speak-request when the setting cannot be read", async () => {
    vi.mocked(invoke).mockRejectedValueOnce(new Error("backend down"));
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    await startHistoryEventListeners();

    await speakRequest();

    expect(historyStore.refresh).toHaveBeenCalledTimes(1);
    expect(error).toHaveBeenCalledWith(
      "[history-events] Failed to read the history setting:",
      expect.any(Error)
    );
    error.mockRestore();
  });
});
