---
title: Operations – Local setup
owner: TBD
sources:
  - package.json
  - vite.config.js
  - vitest.config.ts
  - src-tauri/tauri.conf.json
  - src-tauri/tauri.windows.conf.json
  - src-tauri/Cargo.toml
  - src-tauri/src/control_server.rs
  - src-tauri/src/hotkey.rs
  - src-tauri/src/main.rs
  - src-tauri/src/tts/xai.rs
  - src-tauri/src/tts/fish.rs
  - src-tauri/src/tts/mistral.rs
  - scripts/install-engine.sh
  - scripts/install-engine.ps1
  - browser-extension/package.json
  - .github/workflows/build-linux.yml
  - .github/workflows/build-windows.yml
verified: deb7653
status: current
---

# Running it locally

Target: a fresh clone to a running app.

Setup steps and the command list are in the [README](../../README.md#development) and the [contributing guide](../CONTRIBUTING.md). This page lists only what those pages miss.

## Prerequisites

Start with the list in the [contributing guide](../CONTRIBUTING.md#prerequisites). These versions and packages are not in that list:

- **Bun.** `package.json` names `bun` 1.4.2 in `devEngines.packageManager`, with `onFail: warn`. CI uses `bun-version: latest`.
- **Rust.** CI uses the `stable` toolchain (`.github/workflows/build-windows.yml`, step "Setup Rust toolchain"). `src-tauri/Cargo.toml` sets no `rust-version`.
- **Linux only.** CI installs these packages on `ubuntu-22.04` (`.github/workflows/build-linux.yml`, step "Install Linux build dependencies"): `libasound2-dev`, `libunwind-dev`, `libwebkit2gtk-4.1-dev`, `libgtk-3-dev`, `libgtk-layer-shell-dev`, `libayatana-appindicator3-dev`, `librsvg2-dev`, `libgstreamer1.0-dev`, `gstreamer1.0-plugins-good`, `gstreamer1.0-plugins-bad`, `gstreamer1.0-libav`, `patchelf`, `file`.

## Start the app

```bash
bun install
bun run tauri dev
```

- `bun run tauri dev` runs `bun run dev` first (`src-tauri/tauri.conf.json`, `build.beforeDevCommand`).
- On Windows, `src-tauri/tauri.windows.conf.json` builds the browser host with `cargo` before the dev server starts.
- `bun run dev` alone serves the frontend without the desktop shell (`package.json`, script `dev`).

## Ports

| Port  | Used by                               | Set in                                             | Notes                                                                           |
| ----- | ------------------------------------- | -------------------------------------------------- | ------------------------------------------------------------------------------- |
| 5173  | Vite dev server and the Tauri dev URL | `vite.config.js` (`server.port`)                   | `strictPort: true`. Startup fails when the port is busy.                        |
| 5174  | Hot-reload websocket                  | `vite.config.js` (`server.hmr`)                    | Used only when `TAURI_DEV_HOST` is set.                                         |
| 43117 | Control server (loopback HTTP)        | `src-tauri/src/control_server.rs` (`DEFAULT_ADDR`) | Set `COPYSPEECH_CONTROL_ADDR` to change it. Non-loopback addresses are refused. |

## Test commands

| Command                      | Runs                                                | Directory            |
| ---------------------------- | --------------------------------------------------- | -------------------- |
| `bun run check`              | `svelte-kit sync`, `svelte-check`, then `vp check`  | repo root            |
| `bun run test`               | `vp test run` (Vitest)                              | repo root            |
| `cd src-tauri && cargo test` | Rust tests                                          | repo root            |
| `bun run check`              | `tsc --noEmit`                                      | `browser-extension/` |
| `bun run test`               | Four Bun test files in `tests/`                     | `browser-extension/` |
| `bun run test:browser`       | `bun run build`, then Playwright (`browser-tests/`) | `browser-extension/` |

> Inferred: Run `bun run test`, not bare `bun test`. Bare `bun test` uses Bun's own runner. The project test script is `vp test run`. This page's author did not run bare `bun test`.

> Inferred: Playwright needs browser binaries. The repo does not install them.

Live engine tests are marked `#[ignore]`. They need API keys in the environment: `XAI_API_KEY` (`src-tauri/src/tts/xai.rs`), `FISH_API_KEY` (`src-tauri/src/tts/fish.rs`), `MISTRAL_API_KEY` (`src-tauri/src/tts/mistral.rs`).

## Install an engine for development

```bash
./scripts/install-engine.sh --engine tiny-voca
```

```powershell
.\scripts\install-engine.ps1 -Engine tiny-voca
```

Engine names: `uv`, `kale`, `tiny-voca`, `kitten`, `kokoro`, `piper`, `pocket`, `qwen`, `tontaube-flash`, `neutts`. The shell script usage line and the PowerShell `ValidateSet` list them. The shell script installs `uv` when it is missing. See [engines](../engines.md) for what each engine does.

## Verify

1. Start `bun run tauri dev`. On later starts, the window stays in the tray when `general.start_minimized` is on and a config file exists (`src-tauri/src/main.rs`, `tray::should_start_hidden`). See [configuration](config.md).
2. Run `curl -s http://127.0.0.1:43117/health` while the app runs. The route is in `src-tauri/src/control_server.rs`.
3. Run `bun run test` and `cd src-tauri && cargo test`. Both finish with no failures.

## Common problems

| Symptom                                                                        | Cause                                                                                                                                                                                                                                           | Fix                                                                                                                                                                                                                                                                     |
| ------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Dev server does not start                                                      | Port 5173 is in use (`strictPort: true`)                                                                                                                                                                                                        | Stop the process that uses 5173.                                                                                                                                                                                                                                        |
| Log shows `[Control] Failed to bind`                                           | Port 43117 is in use (`control_server.rs`, `start`)                                                                                                                                                                                             | Stop the other process, or set `COPYSPEECH_CONTROL_ADDR` to another loopback address.                                                                                                                                                                                   |
| Shortcut does not register on Linux                                            | `WAYLAND_DISPLAY` is set, so the app skips registration (`src-tauri/src/hotkey.rs`)                                                                                                                                                             | Use double-copy, the tray, or a compositor bind that posts JSON to `127.0.0.1:43117/speak`; the log line prints a working Hyprland example. See the [README](../../README.md#install).                                                                                  |
| Linux AppImage shows `Audio playback failed: Failed to start the audio device` | A raw `bun run tauri build` AppImage was installed. Its `AppRun.wrapped` exports `GST_PLUGIN_SYSTEM_PATH` to an empty bundled plugin dir and it bundles WebKitGTK 2.50, so WebKit finds no GStreamer plugins and stalls on AudioContext resume. | Install the CI-built AppImage from the release: `build-linux.yml` patches `AppRun.wrapped` (`GST_PLUGIN_SYSTEM_PATH` → `XST_…`), quarantines the bundled gst core and WebKitGTK libs, and removes the empty plugin dir so host GStreamer and `webkit2gtk-4.1` are used. |

## Open questions

- Which Bun version do contributors use? `devEngines` names 1.4.2. CI uses `latest`. (owner: TBD)
