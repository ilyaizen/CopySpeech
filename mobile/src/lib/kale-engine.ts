// Loads the upstream Kale JS API (kale-tts.mjs) and onnxruntime-web from the
// app's own assets, then runs the int8 nano graph on the wasm CPU backend.
// No network is used: every file is packaged under /kale/ and /ort/.
import type { AudioChunk, CancelSignal, Synthesizer } from "./playback/port";
import { splitTextBlocks } from "./text-blocks";

interface KaleStreamChunk {
  text: string;
  audio: Float32Array;
}

interface KaleTts {
  sampleRate?: number;
  listVoices(): Array<{
    id: string;
    name: string;
    description?: string;
    accent?: string;
    label: string;
  }>;
  stream(text: string, options: { voice: string }): AsyncIterable<KaleStreamChunk>;
  preload(voices?: string[] | string): Promise<string[]>;
}

interface OrtModule {
  env: { wasm: { wasmPaths: string; numThreads: number; proxy: boolean } };
}

interface KaleModule {
  KaleTTS: {
    load(
      model: string,
      options: { ort: unknown; graph: string; executionProviders: string[] }
    ): Promise<KaleTts>;
  };
}

export const KALE_MODEL_NAME = "kale-tts-1-nano";
export const KALE_SAMPLE_RATE = 24000;

function assetUrl(path: string, baseUrl: string = document.baseURI): string {
  return new URL(path, baseUrl).href;
}

async function importAsset<T>(path: string): Promise<T> {
  // @vite-ignore keeps these runtime-relative imports out of the bundle: the
  // files resolve against their own URL (kale-tts.mjs imports ../frontend/).
  // SAFETY: T is the export shape the caller declares for an asset packaged with this app under /kale/ or /ort/, so this is a trusted local module, not network input.
  return (await import(/* @vite-ignore */ assetUrl(path))) as T;
}

let ttsPromise: Promise<KaleTts> | null = null;

export function loadKaleTts(): Promise<KaleTts> {
  if (!ttsPromise) {
    ttsPromise = createTts().catch((error) => {
      ttsPromise = null;
      throw error;
    });
  }
  return ttsPromise;
}

async function createTts(): Promise<KaleTts> {
  const ort = await importAsset<OrtModule>("ort/ort.wasm.bundle.min.mjs");
  ort.env.wasm.wasmPaths = assetUrl("ort/");
  // The Capacitor WebView is not cross-origin isolated, so wasm threads
  // cannot share memory; single-threaded wasm needs no SharedArrayBuffer.
  ort.env.wasm.numThreads = 1;
  ort.env.wasm.proxy = false;

  const kale = await importAsset<KaleModule>("kale/js/kale-tts.mjs");
  const tts = await kale.KaleTTS.load(KALE_MODEL_NAME, {
    ort,
    graph: "int8",
    executionProviders: ["wasm"]
  });
  return tts;
}

export function createKaleSynthesizer(): Synthesizer {
  return {
    stream(text: string, voiceId: string, signal: CancelSignal): AsyncIterable<AudioChunk> {
      return generate(text, voiceId, signal);
    }
  };
}

async function* generate(
  text: string,
  voiceId: string,
  signal: CancelSignal
): AsyncIterable<AudioChunk> {
  const tts = await loadKaleTts();
  if (signal.cancelled()) return;
  // Kale normalizes each string synchronously, so a huge selection is fed in bounded blocks
  // with a turn of the event loop between them, which keeps Stop and the UI responsive.
  for (const block of splitTextBlocks(text)) {
    if (block.trim().length === 0) continue;
    await nextTurn();
    if (signal.cancelled()) return;
    const chunks = tts.stream(block, { voice: voiceId });
    for await (const chunk of chunks) {
      if (signal.cancelled()) return;
      yield {
        audio: chunk.audio,
        sampleRate: tts.sampleRate ?? KALE_SAMPLE_RATE,
        text: chunk.text
      };
    }
  }
}

function nextTurn(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}
