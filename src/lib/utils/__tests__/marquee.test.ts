// @vitest-environment jsdom

import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { marquee } from "../marquee";

function fixture() {
  const viewport = document.createElement("div");
  const track = document.createElement("div");
  track.className = "track";
  for (const clone of [false, true]) {
    const list = document.createElement("ul");
    list.className = "provider-list";
    if (clone) list.setAttribute("aria-hidden", "true");
    const item = document.createElement("li");
    const link = document.createElement("a");
    link.href = "#";
    link.textContent = "OpenAI";
    if (clone) link.tabIndex = -1;
    item.append(link);
    list.append(item);
    track.append(list);
  }
  viewport.append(track);
  document.body.append(viewport);
  return viewport;
}

function setupMotion(reduced: boolean) {
  const motion = new EventTarget();
  let isReduced = reduced;
  Object.defineProperty(motion, "matches", { get: () => isReduced });
  vi.stubGlobal("matchMedia", () => motion);
  vi.stubGlobal(
    "IntersectionObserver",
    class {
      observe() {}
      disconnect() {}
    }
  );
  const requestFrame = vi.fn(() => 1);
  const cancelFrame = vi.fn();
  vi.stubGlobal("requestAnimationFrame", requestFrame);
  vi.stubGlobal("cancelAnimationFrame", cancelFrame);
  return {
    motion,
    requestFrame,
    cancelFrame,
    setReduced: (next: boolean) => (isReduced = next)
  };
}

describe("marquee", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    document.body.innerHTML = "";
  });

  it("leaves the transform to CSS under reduced motion", () => {
    const { requestFrame } = setupMotion(true);
    const viewport = fixture();
    const track = viewport.querySelector<HTMLElement>(".track");
    if (!track) throw new Error("track missing");
    track.style.transform = "translateX(-40px)";

    const action = marquee(viewport, -1);

    expect(requestFrame).not.toHaveBeenCalled();
    expect(track.style.transform).toBe("");
    action.destroy();
  });

  it("switches between the rAF loop and the stylesheet loop on motion changes", () => {
    const { motion, requestFrame, cancelFrame, setReduced } = setupMotion(false);
    const viewport = fixture();
    const track = viewport.querySelector<HTMLElement>(".track");
    if (!track) throw new Error("track missing");

    const action = marquee(viewport, 1);
    expect(requestFrame).toHaveBeenCalledTimes(1);

    track.style.transform = "translateX(-40px)";
    setReduced(true);
    motion.dispatchEvent(new Event("change"));
    expect(cancelFrame).toHaveBeenCalledWith(1);
    expect(track.style.transform).toBe("");

    setReduced(false);
    motion.dispatchEvent(new Event("change"));
    expect(requestFrame).toHaveBeenCalledTimes(2);
    action.destroy();
  });
});
