import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { InlineStatus, STATUS_DURATION_MS } from "../inline-status.svelte";

describe("InlineStatus", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("holds one message and clears it after the kind's duration", () => {
    const status = new InlineStatus();
    status.show("success", "Saved");
    expect(status.current).toEqual({ kind: "success", text: "Saved" });

    vi.advanceTimersByTime(STATUS_DURATION_MS.success - 1);
    expect(status.current).not.toBeNull();

    vi.advanceTimersByTime(1);
    expect(status.current).toBeNull();
  });

  it("restarts the timer when a new message replaces the old one", () => {
    const status = new InlineStatus();
    status.show("error", "first");
    vi.advanceTimersByTime(STATUS_DURATION_MS.error - 1000);

    status.show("error", "second");
    vi.advanceTimersByTime(STATUS_DURATION_MS.error - 1);
    expect(status.current?.text).toBe("second");

    vi.advanceTimersByTime(1);
    expect(status.current).toBeNull();
  });

  it("clear removes the message and cancels its timer", () => {
    const status = new InlineStatus();
    status.show("notice", "Copied text was shortened");
    status.clear();
    expect(status.current).toBeNull();
    expect(vi.getTimerCount()).toBe(0);
  });
});
