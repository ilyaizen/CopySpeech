---
title: External control – flows
owner: TBD
sources:
  - src-tauri/src/control_server.rs
  - src-tauri/src/speak_requests.rs
  - src-tauri/src/playback_signal.rs
  - src-tauri/src/abort.rs
  - src-tauri/src/hotkey.rs
  - src-tauri/src/commands/playback.rs
  - src-tauri/src/commands/tts/synthesis.rs
  - scripts/copyspeech.mjs
verified: deb7653
status: current
---

# External control – flows

## Start

1. App setup calls `control_server::start` – `src-tauri/src/main.rs`.
2. The server reads the address from the environment, or uses the default.
3. It binds the address. A bind failure logs a warning. There is no retry.
4. An accept thread runs. Each connection gets its own thread.

## Speak

```mermaid
sequenceDiagram
    participant C as Client
    participant S as Control server
    participant R as Request registry
    participant T as Speech path
    C->>S: POST /speak
    S->>S: parse body, validate engine and effect
    S->>R: register request_id
    alt duplicate id
        R-->>S: duplicate
        S-->>C: 409
    else cancelled before start
        S-->>C: 200 cancelled
    else proceed
        alt on_retrigger is interrupt and file output is off
            S->>T: abort current synthesis and audio
        end
        S->>S: apply effect to active profile, save config
        S->>T: speak_now_for_request
        alt wait is false
            S-->>C: 200 once audible (with id) or when speak returns (without id)
        else wait is true
            S-->>C: 200 when playback ends, or after 600 seconds
        end
    end
```

Code: `src-tauri/src/control_server.rs` `handle_speak`, `run_speak_inner`, `speak`.

Details:

- The text is cut to `trigger.max_text_length` characters before synthesis.
- `post_process` set in the request overrides the default gate. The request flag is sent to the post-process step, which runs even when the setting `require_request_flag` is off. An explicit flag also skips the minimum length check.
- Waiting speaks run one at a time. A second `wait` request queues behind the first.

## Stop

- **All audio** (`POST /stop` with an empty body): stops the synthesis process, bumps the abort generation, emits events, and stops the audio player. Code: `src-tauri/src/abort.rs` `do_abort_synthesis`.
- **One request** (`POST /stop` with an id): cancels the request in the registry. Audio stops only when that request owns playback. The server then emits `playback-reading-dropped`.

## Pause, resume, seek

The server waits up to 2 seconds for the request to own the speakers. It then emits `playback-pause`, `playback-resume`, or `playback-seek`. If the request does not own the speakers in time, the outcome is `not_playing`.

Code: `speak_requests.rs` `dispatch_to_owner`, `commands/playback.rs`.

## Status

1. The playback store calls `report_playback_caption` as caption frames change.
2. The backend stores the last frame.
3. `GET /status` returns the stored frame while it is fresh, or `{"active":false}`.

The server does not push status. Clients poll.

## Hotkey on Wayland

On Linux with Wayland, the app does not register the global hotkey. Settings > Global Hotkey shows the line to add to the compositor config: Omarchy's `bindings.lua`, Hyprland's `hyprland.lua` or `hyprland.conf`, or a desktop shortcut that runs a command. The line runs `wl-paste -n` through `jq -Rs '{text: .}'` into `POST http://127.0.0.1:43117/speak`, and needs wl-clipboard, jq and curl. The file lines unbind the key first, so they replace whatever the key does now. The log points to Settings. See [Trigger](../trigger/README.md).

## Command-line client

`scripts/copyspeech.mjs` offers `health`, `stop`, and `speak`. It uses the same routes as the table in [Data](data.md). The `profiles`, `engines`, and `voices` commands call routes the server does not have.

## Errors

- Read error on a connection: the server closes the connection with no response.
- Synthesis or save failure: 500 with an error body.
- Waiting speaks: up to 2 seconds for playback to settle after a stop. A `/stop` with an id answers at once.

## See also

[Data](data.md) · [States](states.md) · [README](README.md)
