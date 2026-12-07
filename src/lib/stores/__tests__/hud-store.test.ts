import { beforeEach, expect, it } from "vite-plus/test";
import { hudStore } from "../hud-store.svelte";
import type { HudCaptionPayload } from "#lib/types/hud.js";

function caption(overrides: Partial<HudCaptionPayload> = {}): HudCaptionPayload {
  return {
    text: "First reading",
    position_ms: 400,
    duration_ms: 1000,
    paused: false,
    active: true,
    fragment_index: 0,
    reading_progress: 0.2,
    ...overrides
  };
}

function startPayload(text: string) {
  return { text };
}

beforeEach(() => {
  hudStore.handleStop();
});

it("keeps the bars and pause state of an audible reading when a queued reading synthesizes", () => {
  hudStore.handleCaption(caption({ paused: true }));
  hudStore.handleAmplitude({ bars: [0.4, 0.8] });

  hudStore.handleSynthesizing({ text: "Queued reading" });

  expect(hudStore.barValues).toEqual([0.4, 0.8]);
  expect(hudStore.isPaused).toBe(true);
  expect(hudStore.isSynthesizing).toBe(false);
  expect(hudStore.caption?.text).toBe("First reading");
});

it("does not reset elapsed time or pause state when a queued reading starts", () => {
  hudStore.handleCaption(caption({ paused: true }));
  hudStore.setElapsedMs(300);

  hudStore.handleStart(startPayload("Queued reading"));

  expect(hudStore.elapsedMs).toBe(300);
  expect(hudStore.isPaused).toBe(true);
});

it("shows a queued reading's HUD when its audio becomes audible after the earlier run ends", () => {
  hudStore.handleCaption(caption());
  hudStore.handleSynthesizing({ text: "Queued reading" });
  hudStore.handleStop();
  expect(hudStore.isVisible).toBe(false);

  hudStore.handleCaption(caption({ text: "Queued reading", position_ms: 0 }));

  expect(hudStore.isVisible).toBe(true);
  expect(hudStore.isSynthesizing).toBe(false);
});

it("shows the HUD and clears the bars when a playback run starts without a caption", () => {
  hudStore.handleAmplitude({ bars: [0.5] });
  hudStore.handleSynthesizing({ text: "History reading" });

  hudStore.handlePlaybackStart({ text: "History reading" });

  expect(hudStore.isVisible).toBe(true);
  expect(hudStore.isSynthesizing).toBe(false);
  expect(hudStore.barValues).toEqual([]);
});

it("shows the synthesizing HUD for a reading that starts after playback ends", () => {
  hudStore.handleCaption(caption());
  hudStore.handleStop();

  hudStore.handleSynthesizing({ text: "Next reading" });

  expect(hudStore.isSynthesizing).toBe(true);
  expect(hudStore.isVisible).toBe(true);
});

it("reads the caption's reading-relative progress as a percentage", () => {
  hudStore.handleCaption(caption({ reading_progress: 0.25 }));
  expect(hudStore.playbackProgressPercent).toBe(25);

  hudStore.handleCaption(caption({ reading_progress: undefined }));
  expect(hudStore.playbackProgressPercent).toBe(0);
});
