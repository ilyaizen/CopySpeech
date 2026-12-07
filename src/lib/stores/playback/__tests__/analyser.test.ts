// @vitest-environment jsdom

import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import { AudioAnalyser } from "../analyser";

// Scheduled frames by id, so `cancelAnimationFrame` removes one like the browser does.
const frames = new Map<number, FrameRequestCallback>();
let nextFrameId = 1;
const getByteFrequencyData = vi.fn((data: Uint8Array) => data.fill(200));
const emitTo = vi.fn(async () => {});

beforeEach(() => {
  frames.clear();
  nextFrameId = 1;
  getByteFrequencyData.mockClear();
  emitTo.mockClear();
  vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
    const id = nextFrameId++;
    frames.set(id, callback);
    return id;
  });
  vi.stubGlobal("cancelAnimationFrame", (id: number) => {
    frames.delete(id);
  });
  vi.stubGlobal(
    "AudioContext",
    class {
      destination = {};
      createMediaElementSource() {
        return { connect: vi.fn() };
      }
      createAnalyser() {
        return { connect: vi.fn(), frequencyBinCount: 128, getByteFrequencyData };
      }
    }
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
});

/** Run up to `count` scheduled frames, oldest first. */
function runFrames(count: number) {
  for (let i = 1; i <= count; i++) {
    const next = frames.entries().next();
    if (next.done) return;
    frames.delete(next.value[0]);
    next.value[1](i * 20);
  }
}

it("sends amplitude frames to the HUD only while the HUD gate is on", () => {
  const hud = { enabled: false };
  const analyser = new AudioAnalyser();
  analyser.setup(document.createElement("audio"), new AudioContext(), {
    emitTo,
    hudEnabled: () => hud.enabled
  });
  analyser.start();

  // HUD off: no frame is scheduled, so no data is read and no IPC is sent.
  expect(frames.size).toBe(0);
  expect(getByteFrequencyData).not.toHaveBeenCalled();
  expect(analyser.isRunning()).toBe(false);

  // Turning the HUD on mid-reading resumes the bars without a restart.
  hud.enabled = true;
  analyser.refreshHudGate();
  expect(analyser.isRunning()).toBe(true);
  runFrames(1);
  expect(emitTo).toHaveBeenCalledWith("hud", "hud:amplitude", { bars: expect.any(Array) });

  // Turning it off cancels the pending frame, so the loop stops at once.
  hud.enabled = false;
  analyser.refreshHudGate();
  emitTo.mockClear();
  expect(frames.size).toBe(0);
  expect(analyser.isRunning()).toBe(false);
  runFrames(5);
  expect(emitTo).not.toHaveBeenCalled();
});

it("ends the loop without rescheduling when the gate closes before the refresh", () => {
  const hud = { enabled: true };
  const analyser = new AudioAnalyser();
  analyser.setup(document.createElement("audio"), new AudioContext(), {
    emitTo,
    hudEnabled: () => hud.enabled
  });
  analyser.start();
  expect(frames.size).toBe(1);

  hud.enabled = false;
  runFrames(1);
  expect(emitTo).not.toHaveBeenCalled();
  expect(frames.size).toBe(0);
  expect(analyser.isRunning()).toBe(false);
});

it("does not restart after stop(), even when the HUD gate opens", () => {
  const hud = { enabled: true };
  const analyser = new AudioAnalyser();
  analyser.setup(document.createElement("audio"), new AudioContext(), {
    emitTo,
    hudEnabled: () => hud.enabled
  });
  analyser.start();
  analyser.stop();
  expect(frames.size).toBe(0);

  hud.enabled = false;
  analyser.refreshHudGate();
  hud.enabled = true;
  analyser.refreshHudGate();
  expect(frames.size).toBe(0);
  expect(analyser.isRunning()).toBe(false);
});

it("schedules nothing while idle, even with the HUD gate open", () => {
  const analyser = new AudioAnalyser();
  analyser.setup(document.createElement("audio"), new AudioContext(), {
    emitTo,
    hudEnabled: () => true
  });
  analyser.refreshHudGate();
  expect(frames.size).toBe(0);
  expect(analyser.isRunning()).toBe(false);
});

it("starts the loop when setup arrives after start() with the gate open", () => {
  const analyser = new AudioAnalyser();
  analyser.start();
  expect(frames.size).toBe(0);

  analyser.setup(document.createElement("audio"), new AudioContext(), {
    emitTo,
    hudEnabled: () => true
  });
  expect(analyser.isRunning()).toBe(true);
  runFrames(1);
  expect(emitTo).toHaveBeenCalledWith("hud", "hud:amplitude", { bars: expect.any(Array) });
});

it("keeps the HUD gate closed when the caller passes none", () => {
  const analyser = new AudioAnalyser();
  analyser.setup(document.createElement("audio"), new AudioContext(), { emitTo });
  analyser.start();
  runFrames(5);
  expect(emitTo).not.toHaveBeenCalled();
  expect(analyser.isRunning()).toBe(false);
});
