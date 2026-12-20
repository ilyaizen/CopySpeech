import { describe, expect, it } from "vite-plus/test";
import { applyBursts, findOnsets, planBursts } from "../holocall";

const SR = 8000;

// 0.3 s silence, 0.3 s tone, 0.3 s silence, 0.3 s tone.
function twoBursts(): Float32Array {
  const data = new Float32Array(SR * 1.2);
  for (const start of [0.3, 0.9]) {
    for (let i = start * SR; i < (start + 0.3) * SR; i++) data[i] = Math.sin(i * 0.3) * 0.5;
  }
  return data;
}

// 200 tone bursts, one every 0.11 s (0.06 s tone, 0.05 s silence): onsets far closer than the gap.
function fastBursts(): Float32Array {
  const data = new Float32Array(SR * 30);
  for (let b = 0; b < 200; b++) {
    const start = b * 880;
    for (let i = start; i < start + 480; i++) data[i] = Math.sin(i * 0.3) * 0.5;
  }
  return data;
}

// Speech-like: 0.12 s syllables at 0.3 peak over a 0.05 floor, one every 0.2 s. Never silent.
function syllables(): Float32Array {
  const data = new Float32Array(SR * 2.2).fill(0.05);
  for (let b = 0; b < 10; b++) {
    const start = Math.round((b * 0.2 + 0.1) * SR);
    for (let i = start; i < start + 0.12 * SR; i++) data[i] += Math.sin(i * 0.3) * 0.3;
  }
  return data;
}

describe("holocall effect", () => {
  it("finds onsets at burst starts", () => {
    const onsets = findOnsets(twoBursts(), SR);
    expect(onsets).toHaveLength(2);
    expect(Math.abs(onsets[0] - 0.3 * SR)).toBeLessThanOrEqual(SR * 0.01);
    expect(Math.abs(onsets[1] - 0.9 * SR)).toBeLessThanOrEqual(SR * 0.01);
  });

  it("finds syllable starts in speech that never goes silent", () => {
    expect(findOnsets(syllables(), SR)).toHaveLength(10);
  });

  it("plans bursts on vowels, deterministically, at least 0.8 s apart", () => {
    const input = fastBursts();
    const bursts = planBursts(input, SR, 7);
    expect(planBursts(input, SR, 7)).toEqual(bursts);
    expect(bursts.length).toBeGreaterThan(5);
    const gaps = bursts.slice(1).map((b, i) => (b.at - bursts[i].at) / SR);
    expect(Math.min(...gaps)).toBeGreaterThanOrEqual(0.8);
  });

  it("starts each burst 40–120 ms after a word start", () => {
    // 0.3 s tone, 0.1 s silence: onsets 0.4 s apart, wider than the offset range.
    const input = new Float32Array(SR * 30);
    for (let b = 0; b < 75; b++) {
      const start = b * 0.4 * SR;
      for (let i = start; i < start + 0.3 * SR; i++) input[i] = Math.sin(i * 0.3) * 0.5;
    }
    const onsets = findOnsets(input, SR);
    const bursts = planBursts(input, SR, 3);
    expect(bursts.length).toBeGreaterThan(5);
    for (const { at } of bursts) {
      const offset = (at - onsets.findLast((o) => o <= at)!) / SR;
      expect(offset).toBeGreaterThanOrEqual(0.04);
      expect(offset).toBeLessThanOrEqual(0.12 + 1 / SR);
    }
  });

  it("applies bursts in place without adding time or touching other audio", () => {
    const input = twoBursts();
    const burst = { at: Math.round(0.4 * SR), move: "drop" as const, len: 100 };
    const out = applyBursts(input, SR, [burst]);
    expect(out.length).toBe(input.length);
    expect(out.subarray(0, burst.at)).toEqual(input.subarray(0, burst.at));
    expect(out.subarray(burst.at + burst.len)).toEqual(input.subarray(burst.at + burst.len));
    // Past the 2 ms fade, a dropout is silent.
    expect(out[burst.at + 50]).toBe(0);
    // The input is not mutated.
    expect(input[burst.at + 50]).not.toBe(0);
  });

  it("bit-crushes and repeats grains inside the burst", () => {
    const input = twoBursts();
    const at = Math.round(0.4 * SR);
    const crushed = applyBursts(input, SR, [{ at, move: "crush", len: 400 }]);
    expect(crushed.subarray(at + 20, at + 380)).not.toEqual(input.subarray(at + 20, at + 380));
    // Past the fade, crushed samples sit on the 1/16 grid.
    expect((crushed[at + 200] * 16) % 1).toBe(0);
    const grain = Math.round(SR * 0.018);
    const repeated = applyBursts(input, SR, [{ at, move: "repeat", len: 400 }]);
    expect(repeated[at + grain + 50]).toBeCloseTo(input[at + 50], 6);
  });

  it("plans nothing in silence", () => {
    expect(planBursts(new Float32Array(SR), SR, 1)).toEqual([]);
  });
});
