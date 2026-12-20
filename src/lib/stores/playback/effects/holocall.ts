// Holocall effect: a sci-fi holocall voice with a light android tint. A quiet
// rising "link-up" sweep opens each reading. The voice keeps its full band
// with a little presence and air, light compression, a faint 800 Hz ring mod
// and a short room sheen. Brief in-place glitches (bit-crush flickers,
// dropouts, repeated grains) land on vowels every 1.5–3 s. Only the opener
// adds time.
// Design: wayfinder map #112, chain D in docs_internal/research/holocall-dsp.md
// (branch research/holocall-dsp).

import type { Effect } from "./types";

const OPENER = 0.08;
const RING_HZ = 800;
const RING_WET = 0.12;
const ROOM_WET = 0.07;

type Move = "crush" | "drop" | "repeat";

export interface Burst {
  at: number;
  move: Move;
  len: number;
}

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Word starts: 10 ms RMS frames that jump to 2x the quietest of the 3 before. */
export function findOnsets(data: Float32Array, sampleRate: number): number[] {
  const frame = Math.max(1, Math.round(sampleRate * 0.01));
  const frames = Math.floor(data.length / frame);
  const rms = new Float32Array(frames);
  let peak = 0;
  for (let f = 0; f < frames; f++) {
    let sum = 0;
    for (let i = f * frame; i < (f + 1) * frame; i++) sum += data[i] * data[i];
    rms[f] = Math.sqrt(sum / frame);
    peak = Math.max(peak, rms[f]);
  }
  const onsets: number[] = [];
  let last = -Infinity;
  for (let f = 3; f < frames; f++) {
    const quietest = Math.min(rms[f - 3], rms[f - 2], rms[f - 1]);
    if (rms[f] > peak * 0.05 && rms[f] >= 2 * Math.max(quietest, 1e-6) && f - last >= 6) {
      onsets.push(f * frame);
      last = f;
    }
  }
  return onsets;
}

// Glitch mix chosen by ear in the prototype: 60% crush, 25% drop, 15% repeat.
function pickMove(rand: () => number): Move {
  const r = rand();
  return r < 0.6 ? "crush" : r < 0.85 ? "drop" : "repeat";
}

/**
 * Bursts land on vowels (40–120 ms after a word start), not on consonants,
 * so words stay readable. 1.5–3 s apart, never closer than 0.8 s.
 */
export function planBursts(data: Float32Array, sampleRate: number, seed: number): Burst[] {
  const rand = mulberry32(seed);
  const bursts: Burst[] = [];
  let next = 0;
  for (const onset of findOnsets(data, sampleRate)) {
    const at = onset + Math.round((0.04 + rand() * 0.08) * sampleRate);
    if (at < next) continue;
    const move = pickMove(rand);
    const sec =
      move === "crush"
        ? 0.03 + rand() * 0.09
        : move === "drop"
          ? 0.005 + rand() * 0.015
          : 0.04 + rand() * 0.05;
    const len = Math.round(sec * sampleRate);
    if (at + len >= data.length) break;
    bursts.push({ at, move, len });
    next = at + Math.round(Math.max(0.8, 1.5 + rand() * 1.5) * sampleRate);
  }
  return bursts;
}

/** Applies bursts in place on a copy; adds no time. 2 ms edge fades on every move. */
export function applyBursts(data: Float32Array, sampleRate: number, bursts: Burst[]): Float32Array {
  const out = new Float32Array(data);
  const fade = Math.max(1, Math.round(sampleRate * 0.002));
  const hold = Math.max(2, Math.round(sampleRate / 3000));
  const grain = Math.round(sampleRate * 0.018);
  const q = 2 ** 4; // 5-bit
  for (const { at, move, len } of bursts) {
    for (let j = 0; j < len; j++) {
      const env = Math.min(1, j / fade, (len - 1 - j) / fade);
      const dry = data[at + j];
      let wet: number;
      if (move === "crush") wet = Math.round(data[at + j - (j % hold)] * q) / q;
      else if (move === "drop") wet = 0;
      else wet = data[at + (j % grain)];
      out[at + j] = dry + (wet - dry) * env;
    }
  }
  return out;
}

export const holocall: Effect = {
  id: "holocall",
  async process(input: AudioBuffer): Promise<AudioBuffer> {
    const sr = input.sampleRate;
    const nch = input.numberOfChannels;
    // Seed from length: same buffer, same glitches, so cached replays match.
    const bursts = planBursts(input.getChannelData(0), sr, input.length);
    const lead = Math.ceil(OPENER * sr);
    const total = lead + input.length;
    const dur = total / sr;
    const ctx = new OfflineAudioContext(nch, total, sr);

    const voice = ctx.createBuffer(nch, input.length, sr);
    for (let c = 0; c < nch; c++) {
      const glitched = applyBursts(input.getChannelData(c), sr, bursts);
      // SAFETY: applyBursts returns `new Float32Array(data)`, which allocates an ArrayBuffer.
      voice.copyToChannel(glitched as Float32Array<ArrayBuffer>, c);
    }

    // Hard clamp at ±1 so the wet layers never wrap.
    const master = ctx.createWaveShaper();
    master.curve = new Float32Array([-1, 1]);
    master.connect(ctx.destination);
    const wetGain = (v: number) => {
      const g = ctx.createGain();
      g.gain.value = v;
      g.connect(master);
      return g;
    };

    const hp = ctx.createBiquadFilter();
    hp.type = "highpass";
    hp.frequency.value = 150;
    const air = ctx.createBiquadFilter();
    air.type = "highshelf";
    air.frequency.value = 7000;
    air.gain.value = 4;
    const presence = ctx.createBiquadFilter();
    presence.type = "peaking";
    presence.frequency.value = 2500;
    presence.Q.value = 1;
    presence.gain.value = 2;
    const comp = ctx.createDynamicsCompressor();
    comp.threshold.value = -22;
    comp.ratio.value = 2.5;
    comp.attack.value = 0.005;
    comp.release.value = 0.15;

    const src = ctx.createBufferSource();
    src.buffer = voice;
    src.connect(hp).connect(air).connect(presence).connect(comp).connect(master);
    src.start(lead / sr);

    // Android tint: voice times a sine into a gain whose base gain is 0.
    const carrier = ctx.createOscillator();
    carrier.frequency.value = RING_HZ;
    const ring = ctx.createGain();
    ring.gain.value = 0;
    comp.connect(ring);
    carrier.connect(ring.gain);
    ring.connect(wetGain(RING_WET));
    carrier.start(0);
    carrier.stop(dur);

    // Room sheen: 40 ms feedback delay, darkened each pass.
    const delay = ctx.createDelay(0.1);
    delay.delayTime.value = 0.04;
    const fb = ctx.createGain();
    fb.gain.value = 0.3;
    const lp = ctx.createBiquadFilter();
    lp.type = "lowpass";
    lp.frequency.value = 5000;
    comp.connect(delay).connect(lp).connect(fb).connect(delay);
    lp.connect(wetGain(ROOM_WET));

    // Link-up opener: quiet rising sine sweep inside the lead-in.
    const osc = ctx.createOscillator();
    osc.frequency.setValueAtTime(500, 0);
    osc.frequency.exponentialRampToValueAtTime(2400, OPENER - 0.01);
    const env = ctx.createGain();
    env.gain.setValueAtTime(0, 0);
    env.gain.linearRampToValueAtTime(0.08, 0.005);
    env.gain.setValueAtTime(0.08, OPENER - 0.02);
    env.gain.linearRampToValueAtTime(0, OPENER - 0.005);
    osc.connect(env).connect(master);
    osc.start(0);
    osc.stop(OPENER);

    return ctx.startRendering();
  }
};
