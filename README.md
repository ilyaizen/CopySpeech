<div align="center">

<img src="static/app-logo.svg" alt="CopySpeech logo" width="96" />

# CopySpeech

**Double-copy any text. CopySpeech reads it aloud.**

CopySpeech reads your clipboard aloud. Copy the same text twice within 1.5 seconds, and an AI voice speaks it.

[![Release](https://img.shields.io/github/v/release/ilyaizen/CopySpeech)](https://github.com/ilyaizen/CopySpeech/releases)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue)](LICENSE)

[Download](https://github.com/ilyaizen/CopySpeech/releases) · [Changelog](CHANGELOG.md) · [Contributing](docs/CONTRIBUTING.md) · [Issues](https://github.com/ilyaizen/CopySpeech/issues)

</div>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="static/screen-0.4.0-dark.png">
  <img alt="CopySpeech Play page with voice controls" src="static/screen-0.4.0-light.png">
</picture>

_The Chrome companion reads a Wikipedia article aloud. Play the 25-second demo below._

https://github.com/user-attachments/assets/6ca5c67c-2c83-4ce5-bcc9-8db4c6c4b164

## Features

- **Double-copy trigger.** No hotkey needed. The Play page also starts playback.
- **18 built-in engines.** Run them locally or in the cloud. Add any CLI tool or HTTP endpoint. See [docs/engines.md](docs/engines.md).
  - Local: Kale TTS (default, English text only), tiny-voca (English text only), NeuTTS Mini (English text only), Tontaube Flash (English text only), Kokoro, Piper, Kitten, Qwen3-TTS, Pocket.
  - Cloud: Edge-TTS (no API key), OpenAI, ElevenLabs, Cartesia, Fish Audio, xAI, Mistral, Google Gemini, Microsoft Azure.
- **One-click local installs.** Kale TTS and tiny-voca install from onboarding.
- **Live captions.** Words highlight as they play. Captions need an engine that reports timings.
- **Streaming playback.** Local engines start speaking after the first audio window.
- **Speed, pitch, and volume.** Voice profiles save each combination per engine.
- **Text cleanup.** Strips markdown, expands URLs, and normalizes Unicode.
- **Duck other apps (Windows).** Other apps get quieter while CopySpeech speaks.
- **Browser companion.** Reads selected text on a page in Chrome, Edge, and Firefox. The page highlights each word as it plays. In Chrome and Edge, a PDF opens in a reader view.
- **Interface.** 9 languages, right-to-left layouts, dark and light themes, tray icon, and auto-updates.

## Install

Download a build from [Releases](https://github.com/ilyaizen/CopySpeech/releases).

| Platform          | Asset                                                                    |
| ----------------- | ------------------------------------------------------------------------ |
| Windows           | `CopySpeech_<version>_x64-setup.exe` (`.msi` also available)             |
| macOS (Intel)     | `CopySpeech_<version>_x64.dmg` (Apple Silicon runs it through Rosetta 2) |
| Linux             | `.AppImage`, `.deb`, or `.rpm`                                           |
| Browser companion | `CopySpeech-Companion-<version>.zip`                                     |

On first launch, onboarding asks you to pick a voice engine. Kale TTS is the default on every OS; tiny-voca and Edge-TTS are also offered.

**Linux:** Wayland blocks global hotkeys. Use double-copy or the Play page. Double-copy detection needs `wl-clipboard` (`wl-paste`). The AppImage uses the system WebKitGTK 4.1 (`webkit2gtk-4.1` on Arch, `libwebkit2gtk-4.1-0` on Debian/Ubuntu). Playback needs the GStreamer audio plugins; if the app shows `Failed to start the audio device`, install them (`gst-plugins-base gst-plugins-good gst-plugins-ugly gst-libav` on Arch, `gstreamer1.0-plugins-base gstreamer1.0-plugins-good gstreamer1.0-plugins-ugly gstreamer1.0-libav` on Debian/Ubuntu).

### Browser companion (Chrome)

1. Start the desktop app.
2. Extract the companion zip.
3. Open `chrome://extensions`, turn on **Developer mode**, and click **Load unpacked**. Select the extracted folder.
4. Grant per-site access in the extension settings.

**From source:** `browser-extension/dist/` does not exist until you build it. Run `bun run build` in `browser-extension/`, then select `browser-extension/dist/` instead of the zip folder.

Installed Windows builds register the native host for Chrome, detected Chromium browsers, and Firefox at launch. Install the browser extension separately. See [BROWSER_EXTENSION.md](BROWSER_EXTENSION.md).

## Integrations

- **Hermes Desktop and DeepSeek Harness (DSH) plugins.** Speak new assistant replies in those apps. See [CopySpeech-Hermes](https://github.com/ilyaizen/CopySpeech-Hermes) for Hermes and [CopySpeech-DSH](https://github.com/ilyaizen/CopySpeech-DSH) for DSH.
- **Pi extension.** Speak final assistant replies.
- **Claude Code plugin.** Play buttons and live captions in Claude Code. See [CopySpeech-Claude](https://github.com/ilyaizen/CopySpeech-Claude).

## Development

```bash
bun install
bun run tauri dev
```

| Command                      | Purpose                                 |
| ---------------------------- | --------------------------------------- |
| `bun run dev`                | Frontend only, on port 5173             |
| `bun run check`              | Svelte and TypeScript checks, then lint |
| `bun run test`               | Frontend tests (Vitest)                 |
| `bun run tauri build`        | Production build                        |
| `cd src-tauri && cargo test` | Rust tests                              |

**Stack:** Rust and Tauri 2 (backend), Svelte 5 and SvelteKit with TypeScript (frontend), and Bun.

Read [Understanding the Codebase](docs/CONTRIBUTING.md#understanding-the-codebase) before you change code.

## Roadmap

The next release targets lower time-to-first-audio and a smaller VRAM and RAM footprint. The goal is local engines that run well on low-VRAM GPUs and CPU-only machines.

## Contributing

See the [Contributing Guide](docs/CONTRIBUTING.md) for setup, style, and pull request steps.

## License

[MIT](LICENSE)
