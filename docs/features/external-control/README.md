---
title: External control – overview
owner: TBD
sources:
  - src-tauri/src/control_server.rs
  - src-tauri/src/speak_requests.rs
  - src-tauri/src/playback_signal.rs
  - src-tauri/src/abort.rs
  - src-tauri/src/hotkey.rs
  - src-tauri/src/commands/playback.rs
  - scripts/copyspeech.mjs
  - src/lib/stores/playback-store.svelte.ts
verified: deb7653
status: current
---

# External control

External control lets other programs speak text, stop playback, and read the current caption. A local HTTP server in the desktop app does this. Scripts and the bundled command-line client use it.

## Offline narration

`POST /render` returns audio without playback, history entries, or settings changes. Only trusted local processes can use it. Like `/speak`, it has no local authentication. A cloud profile can send text to a provider and incur charges.

Send JSON `{"text":"Read this.","profile_id":"profile-kokoro-default","post_process":false}` with `X-CopySpeech-Render: 1`. Use a numeric loopback Host with port and no Origin. Omit `profile_id` to use the active profile. The optional `post_process` request flag follows the same profile and template rules as `/speak`.

The response contains `wav_base64` (PCM16 WAV), processed `text`, `captions` (native alignment or null), `engine`, `voice`, `profile_id`, `speed`, and `pitch`. Audio and timings use the native clock. Apply speed and pitch once in the client. Divide word times by speed only. Never infer timings from text length.

Split text above 4000 UTF-16 units or 32 MiB of audio. HTTP 409 means busy or cancelled. Wait for the current reading to finish. The server accepts no output paths.

## What it does

- Speaks text sent by a client – `POST /speak`, handled by `handle_speak` in `src-tauri/src/control_server.rs`.
- Stops all audio, or one request by id – `POST /stop`.
- Pauses, resumes, and seeks one request by id – `POST /pause`, `POST /resume`, `POST /seek`.
- Returns the last caption while it is fresh – `GET /status`.
- Reports the server is running – `GET /health`.
- On Linux with Wayland, the app does not register the global hotkey. The compositor binding calls `POST /speak` instead, and Settings shows the line to add – see [Trigger](../trigger/README.md). Other platforms register the hotkey directly.

The server starts once at app launch. No setting turns it on or off. No setting changes its address.

Terms follow the [glossary](../../glossary.md). The speech path is in [engines](../engines/README.md) and [playback](../playback/README.md).

## Components (C4 level 3)

```mermaid
flowchart LR
    client["Scripts and CLI<br/>scripts/copyspeech.mjs"]
    subgraph app["Desktop app"]
        server["Control server<br/>control_server.rs"]
        reg["Request registry<br/>speak_requests.rs"]
        sig["Playback signal<br/>playback_signal.rs"]
        abort["Abort<br/>abort.rs"]
        synth["Speech path<br/>synthesis.rs"]
        pb["Playback commands<br/>commands/playback.rs"]
        store["Playback store<br/>playback-store.svelte.ts"]
    end

    client -->|"HTTP on loopback"| server
    server --> reg
    server --> synth
    server --> abort
    server --> sig
    server --> pb
    store -->|"report_playback_caption"| sig
    pb -->|"playback-pause, playback-resume, playback-seek"| store
    abort -->|"playback-stop"| store
```

| Component         | Responsibility                                      | Code                                 |
| ----------------- | --------------------------------------------------- | ------------------------------------ |
| Control server    | Accepts HTTP, parses requests, returns JSON         | `src-tauri/src/control_server.rs`    |
| Request registry  | Tracks request ids and their outcomes               | `src-tauri/src/speak_requests.rs`    |
| Playback signal   | Holds the last caption and waiters for playback end | `src-tauri/src/playback_signal.rs`   |
| Abort             | Stops synthesis and audio                           | `src-tauri/src/abort.rs`             |
| Playback commands | Emit pause, resume, and seek events                 | `src-tauri/src/commands/playback.rs` |
| CLI               | Calls the routes from a shell                       | `scripts/copyspeech.mjs`             |

## Depends on / used by

- Uses: the speech path (`speak_now_for_request`), the playback store for ownership and events, the caption signal from the HUD path.
- Used by: scripts and the bundled CLI. The hotkey on Wayland.

## See also

[Data](data.md) · [Flows](flows.md) · [States](states.md)
