import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { audioBufferToWavBlob, decodeBase64 } from "../audio-utils";

/** A stand-in AudioBuffer that counts `getChannelData` calls. */
function fakeBuffer(channels: Float32Array<ArrayBuffer>[], sampleRate: number) {
  const getChannelData = vi.fn((channel: number) => channels[channel]);
  const stub: Pick<AudioBuffer, "numberOfChannels" | "sampleRate" | "length" | "getChannelData"> = {
    numberOfChannels: channels.length,
    sampleRate,
    length: channels[0].length,
    getChannelData
  };
  // SAFETY: `audioBufferToWavBlob` reads only these four members. Node has no AudioBuffer to construct.
  const buffer = stub as AudioBuffer;
  return { buffer, getChannelData };
}

const ascii = (text: string) => Array.from(text, (char) => char.charCodeAt(0));

describe("audioBufferToWavBlob", () => {
  it("encodes a stereo buffer to the exact WAV bytes, clamped and interleaved", async () => {
    const { buffer } = fakeBuffer(
      [Float32Array.from([0, 0.5, -1]), Float32Array.from([1, -0.5, 2])],
      8000
    );

    const bytes = new Uint8Array(await audioBufferToWavBlob(buffer).arrayBuffer());

    expect(Array.from(bytes)).toEqual([
      ...ascii("RIFF"),
      48,
      0,
      0,
      0,
      ...ascii("WAVE"),
      ...ascii("fmt "),
      16,
      0,
      0,
      0,
      1,
      0, // PCM
      2,
      0, // channels
      0x40,
      0x1f,
      0,
      0, // 8000 Hz
      0x00,
      0x7d,
      0,
      0, // byte rate 32000
      4,
      0, // block align
      16,
      0, // bits per sample
      ...ascii("data"),
      12,
      0,
      0,
      0,
      // frame 0: 0 and 1 -> 32767
      0x00,
      0x00,
      0xff,
      0x7f,
      // frame 1: 0.5 -> 16383 (truncated), -0.5 -> -16383
      0xff,
      0x3f,
      0x01,
      0xc0,
      // frame 2: -1 -> -32767, 2 clamps to 1 -> 32767
      0x01,
      0x80,
      0xff,
      0x7f
    ]);
  });

  it("reads each channel once, not once per sample", () => {
    const { buffer, getChannelData } = fakeBuffer(
      [new Float32Array(100), new Float32Array(100)],
      24000
    );

    audioBufferToWavBlob(buffer);

    expect(getChannelData).toHaveBeenCalledTimes(2);
  });
});

describe("decodeBase64", () => {
  const bytes = Uint8Array.from([0, 1, 127, 128, 254, 255]);
  const base64 = btoa(String.fromCharCode(...bytes));
  const nativeDescriptor = Object.getOwnPropertyDescriptor(Uint8Array, "fromBase64");

  function setNativeFromBase64(fn: ((input: string) => Uint8Array<ArrayBuffer>) | undefined) {
    if (fn) {
      Object.defineProperty(Uint8Array, "fromBase64", {
        value: fn,
        configurable: true,
        writable: true
      });
    } else {
      Reflect.deleteProperty(Uint8Array, "fromBase64");
    }
  }

  afterEach(() => {
    if (nativeDescriptor) Object.defineProperty(Uint8Array, "fromBase64", nativeDescriptor);
    else Reflect.deleteProperty(Uint8Array, "fromBase64");
  });

  it("falls back to the atob loop when the engine has no Uint8Array.fromBase64", () => {
    setNativeFromBase64(undefined);

    const decoded = decodeBase64(base64);

    expect(decoded).toBeInstanceOf(Uint8Array);
    expect(decoded).toEqual(bytes);
    expect(decoded.buffer.byteLength).toBe(bytes.length);
  });

  it("returns the result of Uint8Array.fromBase64 when the engine has it", () => {
    const fromBase64 = vi.fn((_input: string) => Uint8Array.from([7, 8]));
    setNativeFromBase64(fromBase64);

    expect(decodeBase64(base64)).toEqual(Uint8Array.from([7, 8]));
    expect(fromBase64).toHaveBeenCalledWith(base64);
  });

  it("decodes with this engine's own implementation and still rejects malformed input", () => {
    expect(decodeBase64(base64)).toEqual(bytes);
    expect(() => decodeBase64("***")).toThrow();
  });
});
