import { describe, expect, it } from "vite-plus/test";
import { base64ToBytes, encodePcm16Base64, float32ToPcm16 } from "../pcm";

function decodeInt16(base64: string): Int16Array {
  const bytes = base64ToBytes(base64);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const out = new Int16Array(bytes.byteLength / 2);
  for (let i = 0; i < out.length; i++) out[i] = view.getInt16(i * 2, true);
  return out;
}

describe("PCM16 encoding", () => {
  it("scales float samples and clamps out-of-range values", () => {
    const pcm = float32ToPcm16(new Float32Array([0, 1, -1, 1.5, -1.5, 0.5]));
    expect(Array.from(pcm)).toEqual([0, 32767, -32768, 32767, -32768, 16384]);
  });

  it("round-trips through base64 in little-endian order", () => {
    const source = new Float32Array([0, 0.5, -0.5, 1, -1]);
    const decoded = decodeInt16(encodePcm16Base64(source));
    expect(Array.from(decoded)).toEqual([0, 16384, -16384, 32767, -32768]);
  });

  it("handles audio longer than one base64 chunk", () => {
    const source = new Float32Array(20000);
    for (let i = 0; i < source.length; i++) source[i] = i % 2 === 0 ? 0.25 : -0.25;
    const decoded = decodeInt16(encodePcm16Base64(source));
    expect(decoded.length).toBe(source.length);
    expect(decoded[0]).toBe(8192);
    expect(decoded[1]).toBe(-8192);
    expect(decoded[decoded.length - 1]).toBe(-8192);
  });
});
