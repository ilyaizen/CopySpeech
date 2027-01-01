#!/usr/bin/env node
// Copy the onnxruntime-web wasm runtime into public/ort/ so the WebView loads it
// from the app's own assets (no CDN). The bundle build embeds the JS glue and
// fetches only the wasm binary through ort.env.wasm.wasmPaths.
import { cp, mkdir, stat } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const MOBILE_DIR = join(dirname(fileURLToPath(import.meta.url)), "..");
const DIST = join(MOBILE_DIR, "node_modules", "onnxruntime-web", "dist");
const TARGET = join(MOBILE_DIR, "public", "ort");
const FILES = [
  "ort.wasm.bundle.min.mjs",
  "ort-wasm-simd-threaded.mjs",
  "ort-wasm-simd-threaded.wasm"
];

await mkdir(TARGET, { recursive: true });
for (const file of FILES) {
  const from = join(DIST, file);
  const to = join(TARGET, file);
  let same = false;
  try {
    const [a, b] = await Promise.all([stat(from), stat(to)]);
    same = a.size === b.size && a.mtimeMs <= b.mtimeMs;
  } catch {
    same = false;
  }
  if (!same) await cp(from, to);
}
console.log(`[sync-ort] ${FILES.join(", ")} -> public/ort/`);
