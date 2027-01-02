// @vitest-environment jsdom

import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";

const KEY = "copyspeech-experimental-unlocked";

async function loadStore() {
  vi.resetModules();
  const { experimentalReveal } = await import("#lib/stores/experimental-reveal.svelte");
  return experimentalReveal;
}

beforeEach(() => {
  localStorage.clear();
});

afterEach(() => {
  localStorage.clear();
  vi.restoreAllMocks();
});

it("stays hidden until the seventh click, then toggles on the next seven", async () => {
  const store = await loadStore();
  for (let i = 0; i < 6; i += 1) store.click();
  expect(store.revealed).toBe(false);
  store.click();
  expect(store.revealed).toBe(true);
  expect(localStorage.getItem(KEY)).toBe("true");
  for (let i = 0; i < 6; i += 1) store.click();
  expect(store.revealed).toBe(true);
  store.click();
  expect(store.revealed).toBe(false);
  expect(localStorage.getItem(KEY)).toBeNull();
});

it("starts revealed when the stored unlock is present", async () => {
  localStorage.setItem(KEY, "true");
  const store = await loadStore();
  expect(store.revealed).toBe(true);
});

it("still toggles in memory when storage throws", async () => {
  vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
    throw new Error("denied");
  });
  vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
    throw new Error("denied");
  });
  const store = await loadStore();
  expect(store.revealed).toBe(false);
  for (let i = 0; i < 7; i += 1) store.click();
  expect(store.revealed).toBe(true);
});
