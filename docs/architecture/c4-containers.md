---
title: Architecture – Containers
owner: TBD
sources:
  - src-tauri/src/**
  - src-tauri/Cargo.toml
  - src-tauri/tauri.conf.json
  - src/routes/**
  - browser-extension/src/**
  - browser-extension/manifest.json
  - browser-extension/build.mjs
  - browser-native-host/src/**
  - browser-native-host/install-linux.sh
  - scripts/copyspeech.mjs
  - scripts/engines/*.py
  - Dockerfile
  - nginx.conf
verified: deb7653
status: current
---

# Containers

CopySpeech runs as one desktop process tree. A browser companion and a static landing page sit beside it. The Rust core does the work. The web UI shows state and sends commands.

```mermaid
flowchart LR
    user(["Desktop user"])
    client(["Assistant apps and scripts"])
    browser(["Browser user"])
    subgraph desktop["CopySpeech desktop app"]
        webui["Web UI<br/>SvelteKit SPA in a Tauri window"]
        core["Rust core<br/>Tauri 2 backend"]
        control["Control server<br/>HTTP on 127.0.0.1"]
        bridge["Browser bridge<br/>Named pipe or Unix socket"]
        player["Audio player<br/>rodio"]
        daemons["Engine daemons<br/>Python wrappers in serve mode"]
        oneshot["One-shot engine runs<br/>CLI engines and uv for Edge-TTS"]
        files[("Local JSON files<br/>config, history, telemetry, duck state")]
        cache[("Speech cache<br/>256 MiB budget")]
        logs[("Log files<br/>Rotated, five kept")]
    end
    ext["Browser companion<br/>MV3 extension"]
    host["Native messaging host<br/>copyspeech-browser-host"]
    cloud["Cloud TTS APIs"]
    llm["Post-process LLM endpoint"]
    ffmpeg["ffmpeg<br/>Format conversion"]
    user --> webui
    user -->|"Double-copy"| core
    webui <-->|"Tauri IPC, 92 commands"| core
    client -->|"HTTP JSON"| control
    control --> core
    browser --> ext -->|"Native messaging"| host -->|"Named pipe or Unix socket"| bridge
    bridge --> core
    core --> player
    core --> daemons
    core --> oneshot
    core --> cloud
    core --> llm
    core --> ffmpeg
    core --> files
    core --> cache
    core --> logs
```

## Containers

| Container             | Technology                                             | Responsibility                                                               | Code                                                                                                                                                                   | Deployed as                                                                                                          |
| --------------------- | ------------------------------------------------------ | ---------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| Web UI                | SvelteKit single-page app, Svelte 5, adapter-static    | Play, settings, history, engines, voices, effects, onboarding, and HUD pages | `src/routes/+layout.ts:5-6`, `vite.config.js:4`, `src/routes/hud/+page.svelte`                                                                                         | Built into the desktop app (`src-tauri/tauri.conf.json`, `build.frontendDist`)                                       |
| Rust core             | Rust, Tauri 2                                          | Clipboard watch, synthesis, 92 IPC commands, tray, hotkey, updater, startup  | `src-tauri/src/main.rs:43` (`main`), `:245` (handler list)                                                                                                             | Desktop binary in each installer                                                                                     |
| Control server        | Rust standard library, HTTP/1.1 over TCP               | Health, status, speak, stop, pause, resume, and seek                         | `src-tauri/src/control_server.rs:14` (`DEFAULT_ADDR`), `:98` (`start`), `:685` (`parse_request`), env `COPYSPEECH_CONTROL_ADDR` at `:99`                               | Thread in the core process                                                                                           |
| Browser bridge        | Windows named pipe or Unix socket                      | Accepts the native host connection and relays reading state                  | `src-tauri/src/browser_bridge.rs:50` (`PIPE_NAME`), `:416` (`bridge_socket_path`), `:429` (`start_browser_bridge`)                                                     | Thread in the core process                                                                                           |
| Audio player          | rodio 0.19                                             | Plays streamed audio, pause, seek, speed, and volume                         | `src-tauri/Cargo.toml:18`, `src-tauri/src/audio/player.rs`                                                                                                             | Core process                                                                                                         |
| Engine daemons        | Python wrapper scripts in serve mode                   | Keep a model loaded and stream PCM back (protocol v2)                        | `src-tauri/src/tts/local_daemon.rs:3-24`, `:286-288` (piped stdio)                                                                                                     | One child process per local engine. Stops after an idle timeout (`local_daemon.rs:366`).                             |
| One-shot engine runs  | Child processes: CLI engines and `uv run` for Edge-TTS | Run one request and return its output                                        | `src-tauri/src/tts/cli.rs`, `src-tauri/src/tts/edge.rs:243`                                                                                                            | One child process per request                                                                                        |
| Cloud TTS clients     | reqwest 0.12, blocking, JSON                           | Call provider APIs                                                           | `src-tauri/Cargo.toml:25`, `src-tauri/src/tts/*.rs`                                                                                                                    | Core process                                                                                                         |
| Local JSON files      | JSON on disk                                           | Config, history, telemetry, and duck state                                   | `src-tauri/src/config/mod.rs:358` (`config_path`), `src-tauri/src/history.rs:598` (`history_path`), `src-tauri/src/telemetry.rs:261`, `src-tauri/src/audio_duck.rs:57` | `CopySpeech/` under the user config directory                                                                        |
| Speech cache          | Audio files, named by content hash                     | Repeated text replays without a provider call                                | `src-tauri/src/commands/tts/synthesis.rs:860-866`                                                                                                                      | `CopySpeech/speech-cache` under the user cache directory                                                             |
| Logs                  | flexi_logger                                           | App log with daily or size rotation                                          | `src-tauri/src/logging.rs:7-10`, `:42`                                                                                                                                 | `CopySpeech/logs` under the user data directory                                                                      |
| Browser companion     | MV3 extension, bundled with Bun                        | Reads selected text, highlights words, and sends protocol messages           | `browser-extension/build.mjs`, `browser-extension/manifest.json`, `browser-extension/src/`                                                                             | Chrome build and Firefox build (`browser-extension/build.mjs`). README lists Chrome, Edge, and Firefox as supported. |
| Native messaging host | Rust binary                                            | Converts native messaging frames to the bridge protocol                      | `browser-native-host/src/main.rs:35-37`, `browser-native-host/src/lib.rs:4`                                                                                            | Windows: bundled and registered for Chrome and Firefox at launch. Linux: `browser-native-host/install-linux.sh`.                 |
| Landing page          | nginx 1.29 static image                                | Serves the web build with `VITE_IS_WEB` set                                  | `Dockerfile:1-9`, `nginx.conf`                                                                                                                                         | Coolify image (`Dockerfile:1`)                                                                                       |
| Command-line client   | Node script                                            | Calls the control server from a shell                                        | `scripts/copyspeech.mjs`                                                                                                                                               | Run from the repository                                                                                              |

## Engine kinds

CopySpeech defines 19 engine kinds (`src-tauri/src/config/tts.rs:10-35`). Seventeen are named engines. `Local` runs a CLI command that the user sets. `Http` calls an endpoint that the user sets.

Eight named engines run on the user's machine: TinyVoca, Kale TTS, Tontaube Flash, Kokoro, Piper, Kitten, Qwen, and Pocket. Nine run in the cloud, and Edge-TTS is one of them. Local engine files install to `dirs::data_local_dir()/CopySpeech/engines/<id>` (`src-tauri/src/commands/install.rs:912`). See [engines](../engines.md) for the user view.

## Protocols

| From                       | To                  | Protocol                                                                   | Code                                                                          |
| -------------------------- | ------------------- | -------------------------------------------------------------------------- | ----------------------------------------------------------------------------- |
| Web UI                     | Rust core           | Tauri IPC invoke, 92 commands                                              | `src-tauri/src/main.rs:245`                                                   |
| Command-line client or app | Control server      | HTTP/1.1 with JSON bodies. One request per connection.                     | `src-tauri/src/control_server.rs:685`, `:881`                                 |
| Browser companion          | Native host         | Native messaging: 4-byte little-endian length, then JSON. 256 KiB maximum. | `browser-native-host/src/lib.rs:4-6`                                          |
| Native host                | Browser bridge      | Named pipe `\\.\pipe\copyspeech-browser` on Windows. Unix socket on Linux. | `browser-native-host/src/main.rs:35-37`, `src-tauri/src/browser_bridge.rs:50` |
| Rust core                  | Engine daemon       | One JSON line on stdin. JSON headers and raw PCM on stdout.                | `src-tauri/src/tts/local_daemon.rs:17-24`                                     |
| Rust core                  | Wayland clipboard   | `wl-paste --watch echo` prints one line per copy                           | `src-tauri/src/clipboard/wayland.rs:93`                                       |
| Rust core                  | Cloud TTS providers | HTTPS with provider API keys                                               | `src-tauri/src/tts/*.rs`                                                      |
| Rust core                  | Updater             | HTTPS fetch of `latest.json` from GitHub                                   | `src-tauri/tauri.conf.json:81`                                                |

## Features in these containers

Each feature has its own component diagram (C4 level 3):

- [Trigger](../features/trigger/README.md): double-copy detection and the clipboard listeners.
- [Text preparation](../features/text-preparation/README.md): cleanup and post-processing before speech.
- [Engines](../features/engines/README.md): the engine catalog, daemons, and one-shot runs.
- [Playback](../features/playback/README.md): audio output, controls, and ducking.
- [Captions and HUD](../features/captions-hud/README.md): live captions and the HUD window.
- [History and cache](../features/history-cache/README.md): the history log and the speech cache.
- [Settings and profiles](../features/settings-profiles/README.md): config and voice profiles.
- [Browser companion](../features/browser-companion/README.md): the extension and native host.
- [External control](../features/external-control/README.md): the control server and the command-line client.
- [Install and updates](../features/install-and-updates/README.md): engine installers, the updater, and autostart.

## Open questions

- Which HUD path runs on Linux sessions outside Wayland? `src-tauri/src/main.rs:23` compiles the layer-shell HUD on Linux only. (owner: TBD)
- Who owns the Linux native host install script (`browser-native-host/install-linux.sh`) and its support? (owner: TBD)
