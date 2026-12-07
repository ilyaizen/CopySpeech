// History store refreshes on backend events; listeners are deduplicated and skip non-Tauri runs.

import type { UnlistenFn } from "@tauri-apps/api/event";
import { historyStore } from "#lib/stores/history-store.svelte";
import { isHistoryEffective } from "#lib/experimental-gates";
import { invoke } from "#lib/services/tauri";
import type { AppConfig } from "#lib/types";

// The registration in flight or done. Stop takes it before awaiting, so a stop
// that lands mid-start (HMR remounting the layout) still unlistens what that
// start registers, and the next start registers afresh.
let listeners: Promise<UnlistenFn[]> | null = null;

// Whether a reading can save history: Experimental and History both on, the
// same gate the backend uses. Null until the first read; an unknown value refreshes.
let historySaves: boolean | null = null;

async function readHistoryGate(): Promise<void> {
  try {
    historySaves = isHistoryEffective(await invoke<AppConfig>("get_config"));
  } catch (error) {
    historySaves = null;
    console.error("[history-events] Failed to read the history setting:", error);
  }
}

export async function startHistoryEventListeners(): Promise<void> {
  if (!("window" in globalThis) || !("__TAURI_INTERNALS__" in window)) {
    return;
  }

  listeners ??= (async () => {
    const unlisteners: UnlistenFn[] = [];
    try {
      const { listen } = await import("@tauri-apps/api/event");

      unlisteners.push(
        await listen<void>("history-updated", async () => {
          await historyStore.refresh();
        })
      );

      unlisteners.push(
        await listen<{ text: string }>("speak-request", async () => {
          // Nothing new is saved while history is off, so skip the full-list fetch.
          if (historySaves === false) return;
          setTimeout(async () => {
            await historyStore.refresh();
          }, 100);
        })
      );

      unlisteners.push(
        await listen("config-changed", async () => {
          await readHistoryGate();
        })
      );
    } catch (error) {
      console.error("[history-events] Failed to start event listeners:", error);
    }
    return unlisteners;
  })();
  await listeners;
  // Not awaited: the layout registers its speak-request listener after this call.
  void readHistoryGate();
}

export async function stopHistoryEventListeners(): Promise<void> {
  const pending = listeners;
  listeners = null;
  for (const unlisten of (await pending) ?? []) unlisten();
}

export async function refreshHistory(): Promise<void> {
  await historyStore.refresh();
}
