#!/usr/bin/env node
// Lints AGENTS.md and FAILURE_LOG.md against the repo. Plain node, no dependencies.
// Every finding prints as `file:line  CHECK  token`.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { execFileSync } from "node:child_process";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const DOCS = ["AGENTS.md", "FAILURE_LOG.md"];
const git = (...args) =>
  execFileSync("git", args, { cwd: ROOT, encoding: "utf-8", stdio: ["ignore", "pipe", "ignore"] });
const read = (p) => fs.readFileSync(path.join(ROOT, p), "utf-8");
const tracked = git("ls-files").split("\n").filter(Boolean);

const FILE_EXT =
  /\.(rs|ts|js|mjs|cjs|svelte|json|toml|md|ya?ml|css|html|sh|ps1|py|txt|lock|png|svg|ico)$/;
const SKIP_CHARS = /[\s%<>*?={;]|#\[/;
const SKIP_PREFIX = /^(-|\$|~|http|docs_internal\/|\.claude|\.agents|\.hermes)/;
const BUILTINS = new Set([
  "rgb",
  "rgba",
  "oklch",
  "fill",
  "reqwest",
  "Response",
  "Default",
  "default"
]);
const CODE_LIKE = /_|[a-z][A-Z]|\(|::/;
// JS built-ins (Array#findLast, Promise, ...) are found by reflection, not by a name list.
const isJsBuiltin = (n) =>
  n in globalThis ||
  [Array, String, Object, Map, Set, Promise, Number, Math, JSON].some(
    (c) => n in c || n in (c.prototype ?? {})
  );

function* backticks(text) {
  for (const m of text.matchAll(/`([^`\n]+)`/g))
    yield { token: m[1], line: text.slice(0, m.index).split("\n").length };
}

function fileExists(tok) {
  const t = tok.replace(/\/$/, "");
  const isDir = tok.endsWith("/");
  return tracked.some(
    (f) =>
      f === t ||
      f.endsWith("/" + t) ||
      (!t.includes("/") && path.posix.basename(f) === t) ||
      (isDir && (f.startsWith(t + "/") || f.includes("/" + t + "/")))
  );
}

// A path is fine if tracked, git-ignored (generated), or named literally in source (runtime artifact like `duck-state.json`).
const isIgnored = (p) => {
  try {
    git("check-ignore", "-q", "--", p);
    return true;
  } catch {
    return false;
  }
};
const grepCache = new Map();
function inSource(text, word) {
  const key = `${word}\0${text}`;
  if (!grepCache.has(key)) {
    let hit = false;
    try {
      hit =
        git(
          "grep",
          "-l",
          ...(word ? ["-w"] : []),
          "-F",
          "-e",
          text,
          "--",
          ".",
          ":!AGENTS.md",
          ":!FAILURE_LOG.md",
          ":!CHANGELOG.md",
          ":!docs_internal"
        ).trim() !== "";
    } catch {
      /* exit 1 = no match */
    }
    grepCache.set(key, hit);
  }
  return grepCache.get(key);
}

function checkTokens() {
  const out = [];
  for (const file of DOCS) {
    for (const { token, line } of backticks(read(file))) {
      if (SKIP_CHARS.test(token) || SKIP_PREFIX.test(token) || !/[A-Za-z0-9]/.test(token)) continue;
      if (FILE_EXT.test(token) || token.endsWith("/")) {
        if (!fileExists(token) && !isIgnored(token) && !inSource(token, false))
          out.push({ file, line, check: "DEAD PATH", token });
        continue;
      }
      if (!CODE_LIKE.test(token)) continue;
      const last = token.replace(/\(.*$/, "").split(/::|\./).pop();
      if (!/^[A-Za-z_]\w*$/.test(last) || BUILTINS.has(last) || isJsBuiltin(last)) continue;
      if (!inSource(last, true)) out.push({ file, line, check: "STALE SYMBOL", token });
    }
  }
  return out;
}

function checkAreaParity() {
  const agents = read("AGENTS.md").split("\n");
  const idx = agents.findIndex((l) => l.includes("Areas:"));
  const listed =
    idx < 0
      ? []
      : agents[idx]
          .split("Areas:")[1]
          .trim()
          .replace(/\.$/, "")
          .split(",")
          .map((s) => s.trim())
          .filter(Boolean);
  const headings = read("FAILURE_LOG.md")
    .split("\n")
    .flatMap((l, i) =>
      l.startsWith("## ")
        ? [
            {
              name: l
                .slice(3)
                .replace(/\s*\(.*\)\s*$/, "")
                .trim(),
              line: i + 1
            }
          ]
        : []
    );
  const out = [];
  for (const h of headings)
    if (!listed.includes(h.name))
      out.push({
        file: "FAILURE_LOG.md",
        line: h.line,
        check: "AREA PARITY",
        token: `${h.name} (not in AGENTS.md Areas)`
      });
  for (const a of listed)
    if (!headings.some((h) => h.name === a))
      out.push({
        file: "AGENTS.md",
        line: idx + 1,
        check: "AREA PARITY",
        token: `${a} (no FAILURE_LOG.md heading)`
      });
  return out;
}

function checkStyle() {
  const out = [];
  const banned = ["utilize", "leverage", "delve", "robust", "seamless", "crucial", "paradigm"];
  read("AGENTS.md")
    .split("\n")
    .forEach((text, i) => {
      if (/Avoid\s+utilize/i.test(text)) return; // the rule line lists the banned words
      const line = i + 1;
      if (text.includes("\u2014"))
        out.push({ file: "AGENTS.md", line, check: "AGENTS.md STYLE", token: "em dash" });
      const outside = text.replace(/`[^`]*`/g, "");
      for (const w of banned)
        if (new RegExp(`\\b${w}\\b`).test(outside))
          out.push({ file: "AGENTS.md", line, check: "AGENTS.md STYLE", token: w });
    });
  return out;
}

// Newest numeric v* tag. README names the published build, which can trail package.json while a release is unpublished.
function latestPublishedVersion() {
  const tags = git("tag", "--list", "v*")
    .split("\n")
    .filter((t) => /^v\d+(\.\d+)*$/.test(t));
  if (!tags.length)
    throw new Error("lint-agent-docs: no v<semver> tags found; cannot check README version");
  const parts = (v) => v.slice(1).split(".").map(Number);
  const cmp = (a, b) => {
    const [x, y] = [parts(a), parts(b)];
    for (let i = 0; i < Math.max(x.length, y.length); i++)
      if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) - (y[i] ?? 0);
    return 0;
  };
  return tags.sort(cmp).at(-1).slice(1);
}

function checkVersions() {
  const version = JSON.parse(read("package.json")).version;
  const sources = {
    "README.md": {
      re: /latest (?:published )?version is (\d+(?:\.\d+)*)/,
      expected: latestPublishedVersion()
    },
    "src/lib/version.ts": { re: /VERSION = "([^"]+)"/, expected: version },
    "src-tauri/Cargo.toml": { re: /version = "([^"]+)"/, expected: version },
    "src-tauri/tauri.conf.json": { re: /"version":\s*"([^"]+)"/, expected: version }
  };
  return Object.entries(sources).flatMap(([file, { re, expected }]) => {
    const found = read(file).match(re)?.[1];
    return found === expected
      ? []
      : [
          {
            file,
            line: 1,
            check: "VERSION AGREEMENT",
            token: `expected=${expected} found=${found ?? "(missing)"}`
          }
        ];
  });
}

const findings = [...checkTokens(), ...checkAreaParity(), ...checkStyle(), ...checkVersions()];
const counts = {};
for (const f of findings) {
  counts[f.check] = (counts[f.check] || 0) + 1;
  console.log(`${f.file}:${f.line}  ${f.check}  ${f.token}`);
}
console.log("\nCounts:");
for (const [k, v] of Object.entries(counts)) console.log(`  ${k}: ${v}`);
console.log(`  TOTAL: ${findings.length}`);
process.exit(findings.length ? 1 : 0);
