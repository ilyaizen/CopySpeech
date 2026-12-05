import tailwindcss from "@tailwindcss/vite";
import { defineConfig, lazyPlugins } from "vite-plus";
import { sveltekit } from "@sveltejs/kit/vite";
import adapter from "@sveltejs/adapter-static";
import { vitePreprocess } from "@sveltejs/vite-plugin-svelte";

const host = process.env.TAURI_DEV_HOST;

const ignoredPaths = [
  // Local tool state lives in dot-directories. Keep it out of lint and format.
  // .github is tracked CI config, so the exception keeps it in scope.
  ".*/**",
  "!.github/**",
  "tools/oxlint/house-style/**",
  // Minified build output of the browser extension (built via its own bun build).
  "browser-extension/dist/",
  "browser-extension/dist-firefox/",
  // shadcn-style barrels re-export type-only members from .svelte modules; the
  // lint type-check pass cannot resolve .svelte exports (TS2614 false positives).
  // svelte-check validates these properly via `bun run check`.
  "src/lib/components/ui/**/index.ts"
];

// https://vite.dev/config/
export default defineConfig({
  lint: {
    ignorePatterns: [...ignoredPaths],
    jsPlugins: [
      { name: "vite-plus", specifier: "vite-plus/oxlint-plugin" },
      { name: "house-style", specifier: "./tools/oxlint/house-style/index.ts" }
    ],
    rules: {
      "vite-plus/prefer-vite-plus-imports": "error",
      "house-style/no-chained-type-assertions": "error",
      "house-style/no-conditional-empty-object-spread": "error",
      "house-style/no-known-value-widening": "error",
      "house-style/no-module-mocking": "error",
      "house-style/no-object-parameters": "error",
      "house-style/no-reflect-apply": "error",
      "house-style/no-reflect-get": "error",
      "house-style/no-runtime-typeof": "error",
      "house-style/no-shape-in-symbol-names": "error",
      "house-style/no-unknown-parameters": "error",
      "house-style/no-unknown-returns": "error",
      "house-style/no-unknown-type-aliases": "error",
      "house-style/no-unsafe-dictionary-type": "error",
      "house-style/no-widen-then-assert": "error",
      "house-style/require-safety-comment-for-type-assertion": "error"
    },
    options: { typeAware: true, typeCheck: true }
  },
  fmt: {
    useTabs: false,
    tabWidth: 2,
    singleQuote: false,
    trailingComma: "none",
    printWidth: 100,
    semi: true,
    endOfLine: "lf",
    sortPackageJson: false,
    sortTailwindcss: {},
    svelte: {
      indentScriptAndStyle: true
    },
    ignorePatterns: [
      "node_modules/",
      ".svelte-kit/",
      "build/",
      "dist/",
      "dist-clean/",
      "src-tauri/target/",
      "coverage/",
      ".git/",
      ".obsidian/",
      "src-tauri/",
      ...ignoredPaths
    ]
  },
  plugins: lazyPlugins(() => [
    tailwindcss(),
    sveltekit({
      preprocess: vitePreprocess(),
      adapter: adapter({
        pages: "dist",
        assets: "dist",
        fallback: "index.html",
        precompress: false,
        strict: false
      })
    })
  ]),
  define: {
    "import.meta.env.VITE_IS_WEB":
      process.env.COPYSPEECH_WEB === "1" || process.env.COPYSPEECH_WEB === "true"
  },
  // Vite options tailored for Tauri development and only applied in `tauri dev` or `tauri build`
  //
  // 1. prevent Vite from obscuring rust errors
  clearScreen: false,

  // 2. tauri expects a fixed port, fail if that port is not available
  server: {
    port: 5173,
    strictPort: true,
    host: host || false,
    hmr: host ? { protocol: "ws", host, port: 5174 } : undefined,
    watch: {
      // 3. tell Vite to ignore watching `src-tauri`
      ignored: ["**/src-tauri/**"]
    }
  }
});
