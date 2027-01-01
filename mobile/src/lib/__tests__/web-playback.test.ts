import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { WebPlayback } from "../playback/web";
import type { EnqueueChunk } from "../playback/port";
import { encodePcm16Base64 } from "../pcm";

class FakeAudio {
  static instances: FakeAudio[] = [];
  onended: (() => void) | null = null;
  onerror: (() => void) | null = null;
  preservesPitch = false;
  playbackRate = 1;
  constructor(public readonly src: string) {
    FakeAudio.instances.push(this);
  }
  play(): Promise<void> {
    return Promise.resolve();
  }
  pause(): void {}
}

function chunk(readingId: number): EnqueueChunk {
  return {
    readingId,
    seq: 0,
    pcm16Base64: encodePcm16Base64(new Float32Array(4).fill(0.25)),
    sampleRate: 24000,
    text: "Sentence."
  };
}

beforeEach(() => {
  FakeAudio.instances = [];
  vi.stubGlobal("Audio", FakeAudio);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("WebPlayback", () => {
  it("a Pause pressed before the first sentence holds: enqueue does not start audio", async () => {
    const player = new WebPlayback();
    await player.begin(1);
    await player.pause();

    await player.enqueue(chunk(1));
    expect(FakeAudio.instances).toHaveLength(0);

    await player.resume();
    expect(FakeAudio.instances).toHaveLength(1);
  });

  it("drops chunks for a reading that is not the active one", async () => {
    const player = new WebPlayback();
    await player.begin(1);

    await player.enqueue(chunk(2));
    expect(FakeAudio.instances).toHaveLength(0);

    await player.enqueue(chunk(1));
    expect(FakeAudio.instances).toHaveLength(1);
  });
});
