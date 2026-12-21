# Rebuild CopySpeech Companion for Firefox

Use Bun 1.4.2. Keep the extracted directory structure.
The build uses the native host allowlist for its extension ID and the desktop icons for its toolbar button.

From the extracted root, run

```sh
cd browser-extension
bun install --frozen-lockfile
bun run build:firefox
```

The files in `dist-firefox/` form the extension. Bun bundles and minifies the TypeScript sources.
Mozilla Readability parses a detached copy of each page for article reading.
