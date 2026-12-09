import { describe, expect, it } from "vite-plus/test";
import {
  isCompanionVerified,
  mergeCompanionLiveStatus,
  resolveSelectedBrowser,
  shouldShowCompanionOnboardingStep,
  type CompanionSetupState,
  type DetectedBrowser
} from "../companion-setup.js";

const CHROME: DetectedBrowser = {
  id: "chrome",
  name: "Google Chrome",
  extensions_url: "chrome://extensions"
};

const EDGE: DetectedBrowser = {
  id: "edge",
  name: "Microsoft Edge",
  extensions_url: "edge://extensions"
};

function makeState(overrides: Partial<CompanionSetupState> = {}): CompanionSetupState {
  return {
    browsers: [CHROME],
    staged_path: "C:/Users/Test/AppData/Local/CopySpeech/companion/chrome",
    store_url: null,
    connected: false,
    seen: false,
    automatic: false,
    ...overrides
  };
}

describe("shouldShowCompanionOnboardingStep", () => {
  it("skips Page 2 when state is null", () => {
    expect(shouldShowCompanionOnboardingStep(null)).toBe(false);
  });

  it("skips Page 2 when 0 Chromium browsers are detected", () => {
    expect(shouldShowCompanionOnboardingStep(makeState({ browsers: [] }))).toBe(false);
  });

  it("skips Page 2 when Companion is already connected", () => {
    expect(shouldShowCompanionOnboardingStep(makeState({ connected: true }))).toBe(false);
  });

  it("skips Page 2 when Companion was already seen", () => {
    expect(shouldShowCompanionOnboardingStep(makeState({ seen: true }))).toBe(false);
  });

  it("shows Page 2 when 1+ browsers exist and Companion is not connected or seen", () => {
    expect(shouldShowCompanionOnboardingStep(makeState())).toBe(true);
    expect(shouldShowCompanionOnboardingStep(makeState({ browsers: [CHROME, EDGE] }))).toBe(true);
  });
});

describe("resolveSelectedBrowser", () => {
  it("returns null when no browsers are detected", () => {
    expect(resolveSelectedBrowser([], "chrome")).toBeNull();
  });

  it("returns the matching browser when selectedId exists", () => {
    expect(resolveSelectedBrowser([CHROME, EDGE], "edge")).toEqual(EDGE);
  });

  it("falls back to the first browser when selectedId is empty or unknown", () => {
    expect(resolveSelectedBrowser([CHROME, EDGE], "")).toEqual(CHROME);
    expect(resolveSelectedBrowser([CHROME, EDGE], "brave")).toEqual(CHROME);
  });
});

describe("isCompanionVerified", () => {
  it("returns false when neither connected nor seen", () => {
    expect(isCompanionVerified({ connected: false, seen: false })).toBe(false);
  });

  it("returns true when connected or seen", () => {
    expect(isCompanionVerified({ connected: true, seen: false })).toBe(true);
    expect(isCompanionVerified({ connected: false, seen: true })).toBe(true);
    expect(isCompanionVerified({ connected: true, seen: true })).toBe(true);
  });
});

describe("mergeCompanionLiveStatus", () => {
  it("updates connected and automatic, and latches seen true on connect", () => {
    const initial = makeState({ connected: false, seen: false, automatic: false });
    const connected = mergeCompanionLiveStatus(initial, {
      connected: true,
      seen: false,
      automatic: true
    });
    expect(connected.connected).toBe(true);
    expect(connected.seen).toBe(true);
    expect(connected.automatic).toBe(true);
    expect(connected.browsers).toEqual(initial.browsers);
    expect(connected.staged_path).toBe(initial.staged_path);
  });

  it("keeps seen latched true after disconnect", () => {
    const seenState = makeState({ connected: true, seen: true, automatic: true });
    const disconnected = mergeCompanionLiveStatus(seenState, {
      connected: false,
      seen: false,
      automatic: false
    });
    expect(disconnected.connected).toBe(false);
    expect(disconnected.seen).toBe(true);
    expect(disconnected.automatic).toBe(false);
  });
});
