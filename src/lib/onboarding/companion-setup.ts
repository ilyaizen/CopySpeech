export interface DetectedBrowser {
  id: string;
  name: string;
  extensions_url: string;
}

export interface CompanionSetupState {
  browsers: DetectedBrowser[];
  staged_path: string;
  store_url: string | null;
  connected: boolean;
  seen: boolean;
  automatic: boolean;
}

export interface CompanionLiveStatus {
  connected: boolean;
  seen: boolean;
  automatic: boolean;
}

/**
 * Show onboarding Page 2 only when at least one Chromium browser exists
 * and the Companion extension has not connected or been seen yet.
 */
export function shouldShowCompanionOnboardingStep(state: CompanionSetupState | null): boolean {
  return state !== null && state.browsers.length > 0 && !state.connected && !state.seen;
}

/**
 * Pick the matching browser by id, or fall back to the first detected browser.
 */
export function resolveSelectedBrowser(
  browsers: DetectedBrowser[],
  selectedId: string
): DetectedBrowser | null {
  if (browsers.length === 0) return null;
  return browsers.find((browser) => browser.id === selectedId) ?? browsers[0] ?? null;
}

/**
 * Companion setup is verified once the extension connects or has been seen.
 */
export function isCompanionVerified(
  state: Pick<CompanionSetupState, "connected" | "seen">
): boolean {
  return state.connected || state.seen;
}

/**
 * Merge a live Tauri `browser-companion-status` event into the current setup state.
 * Latches `seen` true once the extension connects or reports seen.
 */
export function mergeCompanionLiveStatus(
  state: CompanionSetupState,
  event: CompanionLiveStatus
): CompanionSetupState {
  return {
    ...state,
    connected: event.connected,
    seen: state.seen || event.seen || event.connected,
    automatic: event.automatic
  };
}
