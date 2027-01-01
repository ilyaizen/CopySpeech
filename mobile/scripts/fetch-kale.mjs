#!/usr/bin/env node
// Fetch the pinned Kale TTS assets for the Android app.
//
// Downloads the int8 model, voices, G2P front-end data (en-us + en-gb) and the
// upstream JS API from KaleComputer/kale-tts-1-nano at one pinned commit into
// .kale-assets/ (gitignored), verifies every file against the repo's
// SHA256SUMS (model, tokenizer, voices) or the checksums recorded below
// (JS + front-end files, which upstream SHA256SUMS does not list), then copies
// the verified tree into public/kale/ so Vite bundles it into the web build
// and the APK packages it.
//
// Everything is served from the app's own assets: no CDN, no network at runtime.
import { createHash } from "node:crypto";
import { createWriteStream } from "node:fs";
import { cp, mkdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const MOBILE_DIR = join(dirname(fileURLToPath(import.meta.url)), "..");
const CACHE_DIR = join(MOBILE_DIR, ".kale-assets");
const PUBLIC_DIR = join(MOBILE_DIR, "public", "kale");

const REPO = "KaleComputer/kale-tts-1-nano";
// Pinned Hugging Face commit (https://huggingface.co/KaleComputer/kale-tts-1-nano/commit/5421c97).
const REVISION = "5421c973389b50a0100f91070157a3879e7a3889";
const BASE_URL = `https://huggingface.co/${REPO}/resolve/${REVISION}/`;

const MODEL_DIR = "models/kale-tts-1-nano";
const VOICE_IDS = ["s057b", "f06", "d03", "w165", "w602", "m3", "t071", "d13", "x328", "h013f"];

// Covered by the upstream SHA256SUMS file (fetched from the same pinned commit).
const MODEL_FILES = [
  "kale-tts-1-nano.onnx",
  "tokenizer.json",
  "voices.json",
  ...VOICE_IDS.flatMap((id) => [`voices/${id}.bin`, `voices/${id}.extra.bin`])
];

// Upstream SHA256SUMS does not list the JS API or the front-end files, so their
// checksums are recorded here from the pinned commit.
const EXTRA_FILES = {
  "js/kale-tts.mjs": "f4e9916197be000d5909035682da83051fb767ecb4d5162d89b77f23f9bb0039",
  "frontend/release-loader.mjs": "5b8becfec5d45a05ff1137ae41ca0fa51af2a466fce3b43bd53007acfd0bfe39",
  "frontend/ettin.js": "53a50173f4131df186462a9b1d56a66df27c569b6e35d5cc2c82d9077da46135",
  "frontend/words/kaleTts.js": "d237965b50e6ffeb2772ab91aa3f01fa5bf2af4e3c41c53442197e4812f8dde9",
  "frontend/words/enGb.js": "74e5ba1d993880c1021f9cba25ccb140bbfba21440d56c8f2045d93992359a24",
  "frontend/words/g2p.bin": "aba532e5e07fb6887e78148957ab29c890374ead77bf555c247d99b2dc0f51f5",
  "frontend/words/lexicon.tsv": "26b698662e26a8cead3dbc766fbdd25ff6a747e73c52681df11f194587b4501a",
  "frontend/words/override.public.tsv":
    "dfda0f2738c3dfa29923c555ff6c6a2977d7ca8e258a0bb6a1b40bae5de60ae0",
  "frontend/words/terms.tsv": "6e42a40cbb9cfcf01748f47ff47bbab356e98b7f6fa92084ca79d7dc35d6beac",
  "frontend/words/en-gb/g2p.bin":
    "21e3753cc506d4bb7ead258dddb61b8c462528f6e0a154f24a89799ad96c9a18",
  "frontend/words/en-gb/lexicon.tsv":
    "564c296d99de362ed683ea1ec3eb2f67ff6b0c9738787309d041c69c2f94f50d",
  "frontend/words/en-gb/override.public.tsv":
    "6e2d1df22dffbbc8b0dd1bfeb922b9fded8d4512486d758d0278b13840eb2adc",
  "frontend/words/en-gb/terms.tsv":
    "6e42a40cbb9cfcf01748f47ff47bbab356e98b7f6fa92084ca79d7dc35d6beac",
  "frontend/dizione/spoken.js": "2ba64d8740c3d30efc04e6f964f4e5e3342dc93671b0d3f0feabf20c2a44cdfd",
  "frontend/dizione/homographs.js":
    "dfb3e1f170d18b31053609a3ce944919105b65678a441804f053a9fae22d9125",
  "frontend/dizione/homographs.data.js":
    "1dc45e2e5ca7ee6d4b6035f1fb66f4c5b0c0e9bce7f0ce6cb5468481989a1cb0",
  "frontend/dizione/tables.js": "7fa8e0f95c3080e28946534fba42b4008905568c2eae553359b49aecc65380c6"
};

const CONCURRENCY = 4;

function sha256(bytes) {
  return createHash("sha256").update(bytes).digest("hex");
}

function parseSums(text) {
  const sums = new Map();
  for (const line of text.split("\n")) {
    const match = /^([0-9a-f]{64})\s+\*?(.+?)\s*$/.exec(line);
    if (match) sums.set(match[2], match[1]);
  }
  return sums;
}

async function fileExists(path) {
  try {
    return (await stat(path)).isFile();
  } catch {
    return false;
  }
}

async function duplicate(source, target) {
  if (await fileExists(target)) {
    const [a, b] = await Promise.all([readFile(source), readFile(target)]);
    if (a.equals(b)) return;
  }
  await mkdir(dirname(target), { recursive: true });
  await cp(source, target);
}

async function download(url, target) {
  const response = await fetch(url);
  if (!response.ok || !response.body) throw new Error(`${url}: HTTP ${response.status}`);
  await mkdir(dirname(target), { recursive: true });
  const part = `${target}.part`;
  const out = createWriteStream(part);
  for await (const chunk of response.body) out.write(chunk);
  await new Promise((resolve, reject) => out.end((error) => (error ? reject(error) : resolve())));
  await rename(part, target);
}

async function fetchVerified(remotePath, expectedSha, cachePath) {
  if (await fileExists(cachePath)) {
    const existing = await readFile(cachePath);
    if (sha256(existing) === expectedSha) return "cached";
  }
  await download(BASE_URL + remotePath, cachePath);
  const downloaded = await readFile(cachePath);
  const actual = sha256(downloaded);
  if (actual !== expectedSha) {
    await rm(cachePath, { force: true });
    throw new Error(`checksum mismatch for ${remotePath}: expected ${expectedSha}, got ${actual}`);
  }
  return "downloaded";
}

async function mapLimited(items, limit, worker) {
  const results = new Array(items.length);
  let next = 0;
  async function run() {
    while (next < items.length) {
      const index = next++;
      results[index] = await worker(items[index], index);
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, run));
  return results;
}

async function main() {
  console.log(`[fetch-kale] ${REPO} @ ${REVISION}`);

  // The claim list is the model files plus the checksums recorded for the JS and front-end files.
  const sumsPath = join(CACHE_DIR, "SHA256SUMS");
  const sumsExpected = "243d78093e65e8023528daa8784b2e2ac0550a270d9937bcf2a7869b24bf8d66";
  if (!(await fileExists(sumsPath)) || sha256(await readFile(sumsPath)) !== sumsExpected) {
    await download(BASE_URL + "SHA256SUMS", sumsPath);
    const got = sha256(await readFile(sumsPath));
    if (got !== sumsExpected)
      throw new Error(`SHA256SUMS checksum mismatch: expected ${sumsExpected}, got ${got}`);
  }
  const sums = parseSums(await readFile(sumsPath, "utf8"));

  const jobs = MODEL_FILES.map((path) => {
    const expected = sums.get(path);
    if (!expected) throw new Error(`SHA256SUMS has no entry for ${path}`);
    return { remote: path, expected, cache: join(CACHE_DIR, MODEL_DIR, path) };
  }).concat(
    Object.entries(EXTRA_FILES).map(([remote, expected]) => ({
      remote,
      expected,
      cache: join(CACHE_DIR, remote)
    }))
  );

  let fetched = 0;
  let cached = 0;
  let bytes = 0;
  await mapLimited(jobs, CONCURRENCY, async (job) => {
    const result = await fetchVerified(job.remote, job.expected, job.cache);
    if (result === "downloaded") fetched++;
    else cached++;
    bytes += (await stat(job.cache)).size;
  });
  console.log(
    `[fetch-kale] verified ${jobs.length} files (${cached} cached, ${fetched} downloaded, ${(bytes / 1048576).toFixed(1)} MB)`
  );

  const copies = [
    [join(CACHE_DIR, MODEL_DIR), join(PUBLIC_DIR, MODEL_DIR)],
    [join(CACHE_DIR, "frontend"), join(PUBLIC_DIR, "frontend")],
    [join(CACHE_DIR, "js"), join(PUBLIC_DIR, "js")]
  ];
  for (const [from, to] of copies) {
    for (const job of jobs) {
      if (!job.cache.startsWith(from)) continue;
      await duplicate(job.cache, join(to, relative(from, job.cache)));
    }
  }
  await writeFile(
    join(PUBLIC_DIR, "README.txt"),
    `Generated by mobile/scripts/fetch-kale.mjs - do not edit, not committed.\n${REPO} @ ${REVISION}\n`
  );
  console.log(`[fetch-kale] copied into ${relative(MOBILE_DIR, PUBLIC_DIR)}/`);
}

main().catch((error) => {
  console.error(`[fetch-kale] ${error.message}`);
  process.exit(1);
});
