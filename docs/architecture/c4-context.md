---
title: Architecture – System context
owner: TBD
sources:
  - README.md
  - src-tauri/src/main.rs
  - src-tauri/src/control_server.rs
  - src-tauri/src/browser_bridge.rs
  - src-tauri/src/clipboard/**
  - src-tauri/src/hotkey.rs
  - src-tauri/src/tts/**
  - src-tauri/tauri.conf.json
  - browser-extension/manifest.json
  - browser-native-host/src/**
  - scripts/copyspeech.mjs
  - Dockerfile
  - nginx.conf
  - src/routes/+layout.svelte
  - src/lib/utils/web-analytics.ts
  - crowdin.yml
  - .github/workflows/*.yml
verified: deb7653
status: current
---

# System context

CopySpeech is a desktop app that reads text aloud. A user copies the same text twice within the double-copy window. The app sends that text to a text-to-speech (TTS) engine and plays the audio.

The default window is 1500 ms (`src-tauri/src/config/mod.rs:218`). The tray, the Play page, the global hotkey, and the browser companion also start playback (`README.md`, Features; `src-tauri/src/hotkey.rs:27`).

```mermaid
flowchart LR
    user(["Desktop user<br/>Copies text, hears speech"])
    browser_user(["Browser user<br/>Selects text on a web page"])
    client(["Assistant app user<br/>Hermes, DSH, Claude Code, Pi"])
    dev(["Maintainer<br/>Builds and publishes releases"])
    visitor(["Web visitor<br/>Reads the landing page"])
    subgraph system["CopySpeech"]
        app["Desktop app<br/>Clipboard reader, TTS orchestrator, player"]
        companion["Browser companion<br/>Extension and native host"]
        landing["Landing page<br/>Web build of the same UI"]
    end
    subgraph external["External systems"]
        os["Operating system<br/>Clipboard, audio output, hotkeys"]
        cloud["Cloud TTS providers<br/>OpenAI, ElevenLabs, Cartesia, others"]
        llm["Post-process LLM<br/>OpenAI-compatible endpoint"]
        hosts["Package and model hosts<br/>GitHub, Hugging Face, PyPI"]
        github["GitHub<br/>Releases, updater manifest, CI"]
        rybbit["Rybbit analytics<br/>Web build only"]
        crowdin["Crowdin<br/>Translation project"]
    end
    user -->|"Copies text, uses tray or hotkey"| app
    browser_user -->|"Reads selected text"| companion
    client -->|"HTTP on 127.0.0.1"| app
    visitor --> landing
    companion -->|"Native messaging, then local pipe or socket"| app
    app -->|"Clipboard, playback, hotkeys"| os
    app -->|"HTTPS with API keys"| cloud
    app -->|"HTTP or HTTPS, when post-processing runs"| llm
    app -->|"Downloads engine files during install"| hosts
    app -->|"Checks for updates"| github
    landing -->|"Loads analytics script"| rybbit
    dev -->|"Runs workflows, publishes releases"| github
    dev -->|"Translation files"| crowdin
```

## Actors and systems

| Actor or system         | Role                                                      | How it connects                                                                      | Code                                                                                                                                                                                                                                                                              | Owner |
| ----------------------- | --------------------------------------------------------- | ------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----- |
| Desktop user            | Copies text, hears speech, changes settings.              | Double-copy, tray, Play page, global hotkey                                          | `src-tauri/src/clipboard/mod.rs:101`, `src-tauri/src/hotkey.rs:27`, `src-tauri/src/tray.rs`                                                                                                                                                                                       | TBD   |
| Browser user            | Selects text on a web page and starts reading.            | Companion extension                                                                  | `browser-extension/manifest.json`, `browser-native-host/src/main.rs:35`                                                                                                                                                                                                           | TBD   |
| Assistant app user      | Sends speak and playback requests from other apps.        | HTTP on `127.0.0.1:43117`, or the `copyspeech.mjs` script                            | `src-tauri/src/control_server.rs:14`, `scripts/copyspeech.mjs`                                                                                                                                                                                                                    | TBD   |
| Web visitor             | Reads the landing page.                                   | Static site from the web build                                                       | `Dockerfile:1`, `nginx.conf`                                                                                                                                                                                                                                                      | TBD   |
| Maintainer              | Builds, tags, and publishes releases.                     | Manual runs of GitHub Actions workflows                                              | `.github/workflows/build-windows.yml:4`, `package.json:23`                                                                                                                                                                                                                        | TBD   |
| Operating system        | Provides clipboard, audio output, hotkeys, and autostart. | Platform APIs                                                                        | `src-tauri/src/clipboard/win32.rs:1`, `src-tauri/src/audio/player.rs`, `src-tauri/src/autostart.rs`                                                                                                                                                                               | n/a   |
| Cloud TTS providers     | Turn text into audio.                                     | HTTPS with a provider API key. Microsoft uses an endpoint the user sets.             | `src-tauri/src/tts/openai.rs:8`, `src-tauri/src/tts/elevenlabs.rs:145`, `src-tauri/src/tts/cartesia.rs:11`, `src-tauri/src/tts/fish.rs:9`, `src-tauri/src/tts/xai.rs:11`, `src-tauri/src/tts/mistral.rs:9`, `src-tauri/src/tts/google.rs:17`, `src-tauri/src/tts/microsoft.rs:52` | TBD   |
| Post-process LLM        | Rewrites text before speech.                              | HTTP to an OpenAI-compatible endpoint. Six presets name providers and local servers. | `src-tauri/src/config/post_process.rs:157-206`                                                                                                                                                                                                                                    | TBD   |
| GitHub                  | Hosts releases, the updater manifest, and build runners.  | HTTPS                                                                                | `src-tauri/tauri.conf.json:81`, `.github/workflows/build-windows.yml:4`                                                                                                                                                                                                           | TBD   |
| Package and model hosts | Supply engine files, model weights, and Python packages.  | HTTPS to GitHub, Hugging Face, and PyPI through `uv`.                                | `scripts/install-extra-engines.ps1`, `scripts/engines/tontaube_assets.py`, `src-tauri/src/tts/edge.rs:243`                                                                                                                                                                        | TBD   |
| Rybbit analytics        | Collects analytics for the landing page.                  | Script tag in the web build only                                                     | `src/routes/+layout.svelte:177-184`, `src/lib/utils/web-analytics.ts:3-4`                                                                                                                                                                                                         | TBD   |
| Crowdin                 | Hosts the translation project for the locale files.       | Crowdin CLI config                                                                   | `crowdin.yml:1-7`                                                                                                                                                                                                                                                                 | TBD   |

> Inferred: Edge-TTS sends requests to a Microsoft WebSocket service through the `edge-tts` Python package. This repository does not name that host (`src-tauri/src/tts/edge.rs:4`).

Local engines run as child processes on the user's machine. [Containers](c4-containers.md) lists them.

## Open questions

- Who owns this document and the product decisions it describes? (owner: TBD)
- Who answers questions about data sent to cloud providers and to Rybbit? (owner: TBD)
- Where does the Pi extension live? The README names it but gives no link. (owner: TBD)
- Is Coolify the final landing host, and is a staging copy planned? `Dockerfile:1` names Coolify. (owner: TBD)

Next: [containers](c4-containers.md), [deployment](deployment.md), [non-functional requirements](nfr.md), [glossary](../glossary.md).
