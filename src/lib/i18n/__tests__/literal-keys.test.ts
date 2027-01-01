import { readdirSync, readFileSync, statSync } from "node:fs";
import { basename, dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vite-plus/test";
import en from "#lib/locales/en.json";

// Guards against `$_("...")` calls whose key is missing from en.json.
// Literal keys are checked directly. A dynamic key (template literal or variable) is
// resolved only through DYNAMIC below, where each call site names the source that
// defines its possible values. A dynamic call with no entry fails the test.

type Catalog = { [key: string]: Catalog | string };

const REPO = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "..");
const SRC = join(REPO, "src");
const GENERATED = "src/lib/i18n/types.ts"; // `$_()` appears only in its doc comments
const SELF = "literal-keys.test.ts";

const read = (rel: string): string => readFileSync(join(REPO, rel), "utf8");

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) walk(path, out);
    else if (/\.(svelte|ts)$/.test(name)) out.push(path);
  }
  return out;
}

function flattenKeys(catalog: Catalog, prefix = ""): string[] {
  return Object.entries(catalog).flatMap(([key, value]) => {
    const path = prefix ? `${prefix}.${key}` : key;
    if (Object.prototype.toString.call(value) !== "[object Object]") return [path];
    // SAFETY: a value that is not a string leaf is a nested object, so it is a Catalog.
    return flattenKeys(value as Catalog, path);
  });
}

// Each `$_(` call: a quoted first argument is a literal key; anything else is dynamic and
// is returned as its source text (up to the first top-level comma or closing bracket).
function scanCalls(source: string) {
  const literal: string[] = [];
  const dynamic: string[] = [];
  const call = /\$_\(/g;
  let match: RegExpExecArray | null;
  while ((match = call.exec(source))) {
    let i = match.index + match[0].length;
    while (/\s/.test(source[i] ?? "")) i++;
    const quote = source[i];
    if (quote === '"' || quote === "'") {
      literal.push(source.slice(i + 1, source.indexOf(quote, i + 1)));
      continue;
    }
    let depth = 0;
    let end = i;
    for (; end < source.length; end++) {
      const c = source[end];
      if ("([{".includes(c)) depth++;
      else if (")]}".includes(c)) {
        if (depth === 0) break;
        depth--;
      } else if (c === "," && depth === 0) break;
    }
    dynamic.push(source.slice(i, end).trim());
  }
  return { literal, dynamic };
}

// Engine entries the panel and engines page can receive: the `id` and `kind` of each entry
// in CLOUD_ENGINES and LOCAL_ENGINES (engine-meta.ts). Cloud engines are the ones with API keys.
function engineEntries(): { id: string; kind: string }[] {
  const src = read("src/lib/components/engine/engine-meta.ts");
  return [...src.matchAll(/id: "([^"]+)",[\s\S]*?kind: "(cloud|local)"/g)].map((m) => ({
    id: m[1],
    kind: m[2]
  }));
}

// The members of an exported string-literal union, e.g. `export type EngineTrait = ...;`.
function unionOf(rel: string, name: string): string[] {
  const m = read(rel).match(new RegExp(`export type ${name} =([\\s\\S]*?);`));
  if (!m) throw new Error(`${name} not found in ${rel}`);
  return [...m[1].matchAll(/"([^"]+)"/g)].map((x) => x[1]);
}

// The members of a literal array assigned to a const, e.g. `const filters = ["all", ...]`.
function arrayLiteral(rel: string, name: string): string[] {
  const m = read(rel).match(new RegExp(`const ${name} = \\[([^\\]]*)\\]`));
  if (!m) throw new Error(`${name} array not found in ${rel}`);
  return [...m[1].matchAll(/"([^"]+)"/g)].map((x) => x[1]);
}

// Every capture of `pattern` in a source file, e.g. each `labelKey: "..."` in a literal table.
const captures = (rel: string, pattern: RegExp) => () =>
  [...read(rel).matchAll(pattern)].map((m) => m[1]);

// Dynamic call sites as [`relative/path::argument source text`, resolver]. Each resolver
// returns the concrete keys that call site can produce, taken from the source that defines them.
const DYNAMIC = new Map<string, () => string[]>([
  [
    "src/routes/onboarding/+page.svelte::choice.detailKey",
    captures("src/lib/onboarding/engine-choices.ts", /detailKey: "([^"]+)"/g)
  ],
  [
    "src/lib/components/settings-page.svelte::section.labelKey",
    captures("src/lib/components/settings-page.svelte", /labelKey: "([^"]+)"/g)
  ],
  // install-dialog picks one of these two keys by lastAction (install or uninstall).
  [
    "src/lib/components/engine/install-dialog.svelte::failedKey",
    () => ["engines.installFailed", "engines.uninstallFailed"]
  ],
  // The engines page takes the conflict engine from envKeySources, which holds API-key
  // (cloud) engines only.
  [
    "src/routes/engines/+page.svelte::`engine.${envKeyConflict.engine}.title`",
    () =>
      engineEntries()
        .filter((e) => e.kind === "cloud")
        .map((e) => `engine.${e.id}.title`)
  ],
  [
    "src/lib/components/engine/engine-panel.svelte::`engine.${entry.id}.title`",
    () => engineEntries().map((e) => `engine.${e.id}.title`)
  ],
  [
    "src/lib/components/engine/engine-panel.svelte::`engine.${entry.id}.description`",
    () => engineEntries().map((e) => `engine.${e.id}.description`)
  ],
  [
    "src/lib/components/engine/engine-panel.svelte::`engine.traits.${trait}`",
    () =>
      unionOf("src/lib/components/engine/engine-meta.ts", "EngineTrait").map(
        (t) => `engine.traits.${t}`
      )
  ],
  [
    "src/lib/components/engine/engine-panel.svelte::`engine.apiSetup.${entry.placeholderKey}`",
    () =>
      captures("src/lib/components/engine/engine-meta.ts", /placeholderKey: "([^"]+)"/g)().map(
        (k) => `engine.apiSetup.${k}`
      )
  ],
  // The template renders "installed" and "all" in their own {#if} branches, so the
  // dynamic expression only runs for the remaining filter values.
  [
    "src/lib/components/engine/engine-setup.svelte::`engine.kind.${kind}`",
    () =>
      arrayLiteral("src/lib/components/engine/engine-setup.svelte", "filters")
        .filter((k) => k !== "installed" && k !== "all")
        .map((k) => `engine.kind.${k}`)
  ],
  [
    "src/lib/components/settings/sanitization-settings.svelte::`settings.sanitization.${toggle.labelKey}`",
    () =>
      captures(
        "src/lib/components/settings/sanitization-settings.svelte",
        /labelKey: "([^"]+)"/g
      )().map((k) => `settings.sanitization.${k}`)
  ],
  [
    "src/lib/components/settings/sanitization-settings.svelte::`settings.sanitization.${toggle.tooltipKey}`",
    () =>
      captures(
        "src/lib/components/settings/sanitization-settings.svelte",
        /tooltipKey: "([^"]+)"/g
      )().map((k) => `settings.sanitization.${k}`)
  ],
  [
    "src/lib/components/engine/profile-manager.svelte::t.labelKey",
    captures("src/lib/components/engine/profile-manager.svelte", /labelKey: "([^"]+)"/g)
  ]
]);

describe("i18n keys used in code exist in en.json", () => {
  const enCatalog: Catalog = en;
  const enKeys = new Set(flattenKeys(enCatalog));

  it("every literal and explicitly resolved dynamic $_() key is in en.json", () => {
    const missing: string[] = [];
    const unlisted: string[] = [];
    let literalCount = 0;
    let dynamicCount = 0;
    for (const file of walk(SRC)) {
      const rel = relative(REPO, file).split("\\").join("/");
      if (rel === GENERATED || basename(file) === SELF) continue;
      const { literal, dynamic } = scanCalls(readFileSync(file, "utf8"));
      literalCount += literal.length;
      dynamicCount += dynamic.length;
      for (const key of literal) if (!enKeys.has(key)) missing.push(`${rel}: ${key}`);
      for (const expr of dynamic) {
        const resolve = DYNAMIC.get(`${rel}::${expr}`);
        if (!resolve) {
          unlisted.push(`${rel}: $_(${expr})`);
          continue;
        }
        for (const key of resolve()) {
          if (!enKeys.has(key)) missing.push(`${rel}: ${key} (from ${expr})`);
        }
      }
    }
    // An empty scan would pass vacuously; the counts guard against that.
    expect(literalCount).toBeGreaterThan(200);
    expect(dynamicCount).toBeGreaterThan(10);
    expect(unlisted).toEqual([]);
    expect(missing).toEqual([]);
  });
});
