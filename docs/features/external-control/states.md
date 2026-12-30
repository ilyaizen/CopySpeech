---
title: External control – states
owner: TBD
sources:
  - src-tauri/src/speak_requests.rs
  - src-tauri/src/control_server.rs
  - src-tauri/src/playback_signal.rs
  - scripts/copyspeech.mjs
  - src-tauri/src/browser_bridge.rs
  - src-tauri/src/commands/playback.rs
  - src-tauri/src/commands/tts/queued_gate.rs
  - src-tauri/src/commands/tts/synthesis/render.rs
  - src/lib/stores/playback-store.svelte.ts
verified: deb7653
status: current
---

# External control – states

## Request

Each `request_id` moves through these states in the registry.

```mermaid
stateDiagram-v2
    [*] --> Registered: POST /speak
    Registered --> Audible: first audio plays
    Registered --> Cancelled: POST /stop with id
    Audible --> Finished: playback ends
    Audible --> Cancelled: POST /stop with id
    Registered --> Finished: synthesis ends with no audio
    Finished --> [*]
    Cancelled --> [*]
```

| State      | Meaning                                           | Code                |
| ---------- | ------------------------------------------------- | ------------------- |
| Registered | Id is reserved. Synthesis has not produced audio. | `speak_requests.rs` |
| Audible    | Audio plays. A `wait: false` speak answers here.  | `control_server.rs` |
| Finished   | Playback ended.                                   | `speak_requests.rs` |
| Cancelled  | A stop with the id arrived.                       | `speak_requests.rs` |

A stop that arrives before its speak registers answers `preempted`. A duplicate id while the request is registered gets 409. A stop for an id that already ended returns `already_finished` or `already_cancelled`.

## Caption signal

- **Active:** a caption frame arrived in the last 4 seconds. `GET /status` returns it.
- **Inactive:** no frame, the last frame is older than 4 seconds, or the playback store sent an inactive marker. `GET /status` returns `{"active":false}`.

## Server

- **Listening:** the server bound the address at launch.
- **Not running:** the address was not loopback, or the bind failed. The server logs the reason. It does not retry, and no setting restarts it.

## Implicit machines

Static reading at c42b01a. The sections above were marked verified at deb7653 and are not re-verified here. Full catalog: [implicit state machines](../implicit-state-machines.md).

### Dispatch, execution and render

#### CT-09 Control acceptance versus playback execution

Status: undocumented.
Initial state: Transport event reaches store.
Transitions:

- Pause [already paused or not playing] -> no-op; else -> scheduler pause or element pause with idle park.
- Resume [not paused] -> no-op; else -> scheduler resume or `playAudio`.
- Seek [zero/nonfinite] -> no-op; else -> scheduler skip or element seek (with a 120 ms gap, except a forward skip past the end of a playing fragment) or previous-fragment rewind.

Effects: Rust has already answered the action from ownership alone; there is no execution result or acknowledgement event, emit failure only warns, and browser pause and resume emit the same events without an ownership gate, while browser seek emits `playback-seek-to`.
Reset and error: Outcome says paused/resumed/seeked even when the store ignores it; docs describe store transitions and ownership claim, not this missing acknowledgement or reply-state divergence.
Code: `src/lib/stores/playback-store.svelte.ts:1697-1761`; `src/lib/stores/playback-store.svelte.ts:1819-1854`; `src/lib/stores/playback-store.svelte.ts:1986-1996`; `src-tauri/src/control_server.rs:681-695`; `src-tauri/src/commands/playback.rs:46-66`; `src-tauri/src/browser_bridge.rs:952-1005`; `src/lib/stores/playback-store.svelte.ts:51-51`; `src-tauri/src/control_server.rs:200-238`.
Docs: `docs/features/playback/states.md § Playback view (webview)`; `docs/features/external-control/data.md:59-60`.

#### CT-10 Offline render segment

Status: undocumented.
Initial state: POST `/render`.
Transitions:

- Transport headers checked [Origin absent, one numeric loopback Host, `X-CopySpeech-Render: 1`] else 403; a header line without a colon -> 400.
- Body parsed with unknown fields denied and validated [1..4000 UTF-16 units, nonempty profile id] else 400.
- Handler [peer not loopback] -> 403; app async mutex `try_lock` [busy] -> 409 synthesis busy.
- Clone config, enter `render_segment`: queued-gate `try_render_turn` [held] -> 409 reading busy; helper abort scope; profile lookup [missing] -> 400; sanitize [empty] -> 400; post-process; text [empty or over 4000] -> 400; paginate optionally.
- Per part [aborted] -> 409 cancelled, synthesis failure -> 500, empty/cancelled -> 500, cumulative > 32 MiB -> 413, non-native engine -> drops captions.
- Concat failure or WAV ≤ 44 bytes or > 32 MiB -> 500; reply JSON with base64 WAV, text, captions, engine, voice, profile, speed, pitch.

Effects: No history or config write; docs README describes offline narration and 409 busy/cancelled; the data routes table omits the route.
Reset and error: Error ordering as above; no writes.
Code: `src-tauri/src/control_server.rs:240-257`; `src-tauri/src/control_server.rs:718-744`; `src-tauri/src/control_server.rs:770-775`; `src-tauri/src/commands/tts/synthesis/render.rs:5-123`; `src-tauri/src/commands/tts/queued_gate.rs:73-80`.
Docs: `docs/features/external-control/README.md:21-29`; `docs/features/external-control/data.md:38-50`.
Note: Secondary for reading turn (SY-03 canonical); CT-10 owns the render segment.

### CLI and browser control

#### CT-11 Bundled CLI client

Status: undocumented.
Initial state: Invocation.
Transitions:

- Parse cmd/subcmd/rest; base from `COPYSPEECH_CONTROL_ADDR`/`COPYSPEAK_CONTROL_ADDR` with http default.
- Request fetch [network failure] -> exit 1 unreachable; [non-OK] -> exit 1 body/status; empty body -> null else JSON parse (invalid JSON throws).
- `health` -> GET; `stop` [optional `--request-id` value checked against option names] -> POST `/stop` with optional id.
- `speak` -> stdin or filtered joined args [blank] -> exit 1, sends `text`, `profile`, `persist_selection`, `post_process`, `wait`, `request_id`; reply `cancelled` -> prints cancelled else ok, and `--ack` still writes a 10 ms silent WAV after either result; no profile resolution.
- `profiles`/`engines`/`voices` -> call absent server routes and exit 1 through the non-OK path; help -> exits 0.

Effects: Docs name the routes and missing routes, omit cancelled ack, payload projection and local exit behaviour.
Reset and error: Exit codes as above; invalid JSON throws.
Code: `scripts/copyspeech.mjs:5-31`; `scripts/copyspeech.mjs:33-56`; `scripts/copyspeech.mjs:67-97`; `scripts/copyspeech.mjs:98-164`; `scripts/copyspeech.mjs:165-190`.
Docs: `docs/features/external-control/flows.md:87-89`; `docs/features/external-control/README.md:19-29`.

## See also

[Flows](flows.md) · [Data](data.md) · [README](README.md)
