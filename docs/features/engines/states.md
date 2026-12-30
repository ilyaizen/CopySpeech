---
title: Engines – states
owner: TBD
sources:
  - src-tauri/src/tts/local_daemon.rs
  - src-tauri/src/tts/cli.rs
  - src-tauri/src/tts/edge.rs
  - src-tauri/src/commands/install.rs
  - src-tauri/src/commands/config.rs
  - src-tauri/src/main.rs
  - src-tauri/src/commands/tts/health.rs
  - src/lib/components/engine/engine-setup.svelte
  - src/lib/components/layout/app-footer.svelte
verified: deb7653
status: current
---

# Engines – states

Two lifecycles matter here. The first is the resident daemon for each local engine. The second is the shared cooldown that Edge-TTS keeps. Both live in process memory. Nothing in them is saved to disk.

## Daemon slot (per local engine)

Each daemon engine has one slot in the pool (`SLOTS` in `src-tauri/src/tts/local_daemon.rs`). The slot holds at most one process. Its key is the command plus the serve args. A changed voice, model, device, or speed changes the key.

```mermaid
stateDiagram-v2
    [*] --> Cold
    Cold --> Starting : prewarm with a new key
    Starting --> Idle : READY 2 within the load budget
    Starting --> Unsupported : handshake fails or budget ends
    Unsupported --> Starting : new key or install success
    Idle --> Streaming : request with the same key
    Streaming --> Idle : end frame and healthy stream
    Streaming --> Cold : consumer drops or pipe fails
    Idle --> Cold : request write or header fails
    Idle --> Cold : idle timeout reached
    Idle --> Cold : another run calls retire idle
    Idle --> [*] : app exit
```

| ID  | From        | To          | Trigger                                                                                                                                                                      | Guard                                                                                                                                 | Code                                                                                                                                                                                          |
| --- | ----------- | ----------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| T1  | Cold        | Starting    | `prewarm`: app start, settings save, onboarding, install success, profile change, or a one-shot run that succeeded                                                           | Wrapper and manifest exist (`wrapper_installed`). Key differs from the pooled key and from the unsupported key. Lease acquired first. | `local_daemon.rs` `prewarm`; `cli.rs` `prewarm`; `main.rs` startup; `commands/config.rs`; `commands/onboarding.rs`; `commands/install.rs` `note_install_finished`; `commands/tts/profiles.rs` |
| T2  | Starting    | Idle        | Wrapper prints `READY 2`                                                                                                                                                     | Line arrives within `DEFAULT_MODEL_LOAD_BUDGET_MS` (180000 ms)                                                                        | `local_daemon.rs` `start`, `read_handshake`, `check_handshake`                                                                                                                                |
| T3  | Starting    | Unsupported | Bare `READY` (protocol v1), another line that starts with `READY`, end of output, budget expired, or spawn error. Blank lines and lines without a `READY` start are skipped. | Key stored as `unsupported`                                                                                                           | `local_daemon.rs` `check_handshake`, `start`, `prewarm`                                                                                                                                       |
| T4  | Unsupported | Starting    | Config change gives a new key, or install succeeds                                                                                                                           | `clear_unsupported` clears the verdict on install success                                                                             | `local_daemon.rs` `clear_unsupported`; `commands/install.rs` `note_install_finished`                                                                                                          |
| T5  | Idle        | Streaming   | Synthesis asks for a stream                                                                                                                                                  | Not busy, pooled key equals request key, lease held                                                                                   | `local_daemon.rs` `try_stream` (takes the daemon)                                                                                                                                             |
| T6  | Streaming   | Idle        | End frame read                                                                                                                                                               | Stream ended without error and the consumer kept reading                                                                              | `local_daemon.rs` `try_stream` worker thread                                                                                                                                                  |
| T7  | Streaming   | Cold        | Consumer drops its receiver (abort)                                                                                                                                          | Send fails, so `healthy` is false and the daemon drops                                                                                | `local_daemon.rs` `try_stream`                                                                                                                                                                |
| T8  | Streaming   | Cold        | Read error, short read, or `{"ok":false}` frame                                                                                                                              | Error sent as `ChunkItem::Failed`, daemon drops                                                                                       | `local_daemon.rs` `read_item`, `try_stream`                                                                                                                                                   |
| T9  | Idle        | Cold        | Header read or request write fails                                                                                                                                           | Daemon drops and its process is killed. Caller runs one-shot.                                                                         | `local_daemon.rs` `try_stream` (`begin` error arm)                                                                                                                                            |
| T10 | Idle        | Cold        | Idle time reaches the timeout                                                                                                                                                | Timeout above 0. Idle clock older than timeout. Not busy. Lease acquired.                                                             | `local_daemon.rs` `reap_expired`, `idle_expired`, `ensure_reaper` (30 s interval)                                                                                                             |
| T11 | Idle        | Cold        | Another run calls `retire_idle`                                                                                                                                              | None. Every idle daemon of every engine drops.                                                                                        | `local_daemon.rs` `retire_idle`; callers in `cli.rs` (one-shot run, Python health check) and `local_daemon.rs` `prewarm`                                                                      |
| T12 | Idle        | [*]         | App exit                                                                                                                                                                     | `RunEvent::Exit`                                                                                                                      | `main.rs` `shutdown` call; `Daemon::drop` kills the child                                                                                                                                     |
| T13 | Starting    | Starting    | Same-key request arrives during start                                                                                                                                        | Waits up to the load budget, then runs one-shot                                                                                       | `local_daemon.rs` `wait_for_start`, `try_stream`                                                                                                                                              |

When `try_stream` returns nothing, the caller runs the one-shot command (`cli.rs` `synthesize_with_captions`). A successful one-shot run then calls `prewarm` again, unless the run was a preview or aborted.

### Process lease

Every local operation takes one process-wide lease (`RESOURCE`, `acquire_resource` in `local_daemon.rs`). Starts, streams, one-shot runs, reaping, and Python health checks queue behind it. A waiting caller checks every 100 ms. It gives up when its reading is aborted. The lease covers the whole stream, because the stream thread owns the lease until it ends.

## Edge-TTS cooldown

`EdgeCooldown` in `src-tauri/src/tts/edge.rs` is one object for the whole process. It has an `until` time and a strike count. A request waits while `until` lies in the future.

```mermaid
stateDiagram-v2
    [*] --> Clear
    Clear --> Waiting : request starts, one second spacing
    Clear --> Waiting : HTTP 429, strike count goes up
    Waiting --> Waiting : another 429 or request, later time wins
    Waiting --> Clear : time passes
    Clear --> Clear : success resets strikes
    Waiting --> Waiting : success resets strikes
```

| ID  | Trigger                       | Effect                                                                                                                                                                  | Code                                                 |
| --- | ----------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------- |
| E1  | Request starts                | `until` moves to the later of its old value and now plus 1 s (`REQUEST_SPACING`). A request during a cooldown does not shorten it.                                      | `edge.rs` `reserve_start`, `EdgeTtsBackend::request` |
| E2  | Failure line reports HTTP 429 | Strikes go up. `until` moves to the later of old and new. Delay is `Retry-After`, clamped to 1 to 300 s. Without `Retry-After`, the ladder is 5, 10, 20, 40, then 60 s. | `edge.rs` `rate_limited`, `parse_failure`            |
| E3  | Successful request            | Strikes reset to 0. `until` is kept.                                                                                                                                    | `edge.rs` `succeeded`                                |
| E4  | Wait exceeds 30 s budget      | Request fails with "Edge is cooling down"                                                                                                                               | `edge.rs` `wait_for_slot`, `MAX_WAIT`                |

A 403 or 429 also sets the `refused` flag for that request. `failure_is_final` then tells the retry layer not to retry (`commands/tts/synthesis.rs` `synthesize_async`).

## Implicit machines

Static reading at c42b01a. The sections above were marked verified at deb7653 and are not re-verified here. Full catalog: [implicit state machines](../implicit-state-machines.md).

### Output streaming, probe and daemon recovery

#### SY-13 Local probe

Status: undocumented.
Initial state: Untested.
Transitions:

- Test [local spec] -> blocking Hello clip -> inspect output -> health result, not playback.
- Missing spec, malformed clip or synthesis failure -> diagnostic.
- Next test -> recomputes.

Effects: One-shot reading flow is not probe result classification.
Reset and error: Failures yield a diagnostic; next test recomputes.
Code: `src-tauri/src/commands/tts/health.rs:206-344`; `src-tauri/src/commands/tts/health.rs:426-466`.
Docs: `docs/features/engines/flows.md:81-123`.
Note: Primary for probe result classification; CF-13 maps here.

### Footer availability and setup test

#### CF-12 Footer availability

Status: undocumented.
Initial state: Unknown.
Transitions:

- Probe [not checking and forced or TTL elapsed] -> checking, timestamp before IPC.
- Result -> available/unavailable; rejection -> error; subsequent eligible probe -> retries.
- Force -> cannot supersede in-flight check; listening -> affects display separately.

Effects: Explicit TS `AvailabilityStatus` union; daemon states are not footer states.
Reset and error: Rejection yields error; eligible probe retries; force cannot supersede in-flight check.
Code: `src/lib/components/layout/app-footer.svelte:35-105`; `src-tauri/src/commands/tts/health.rs:99-122`; `src-tauri/src/commands/tts/health.rs:466-518`.
Docs: `docs/features/engines/states.md § Daemon slot (per local engine); § Process lease; § Edge-TTS cooldown`.

#### CF-13 Setup test arbitration

Status: undocumented.
Initial state: Idle.
Transitions:

- Test [no test/install/dialog] -> testing, capture revision.
- Dirty cloud -> saves first; save rejection -> clears current test and reports.
- Local -> runs one-shot clip and checks audio shape; others -> use config probe.
- Current result -> success/fail with message; exception -> fail; stale/destroyed -> ignored; finally -> release active slot.

Effects: No UI test ownership diagram; probe classification is SY-13's.
Reset and error: Save rejection clears current test; stale/destroyed ignored; finally releases slot.
Code: `src/lib/components/engine/engine-setup.svelte:116-156`; `src-tauri/src/commands/tts/health.rs:206-240`; `src-tauri/src/commands/tts/health.rs:262-324`.
Docs: `docs/features/engines/states.md § Daemon slot (per local engine); § Process lease; § Edge-TTS cooldown`.
Note: Secondary for probe classification; SY-13 is canonical.

## Findings

- `EngineRuntimeStatus` is a struct with `installed` and `provider` (`src-tauri/src/commands/install.rs`). The name suggests a status enum with daemon state. No warm, cold, or busy state reaches the Engines page.
- A start that takes over 180 s, or fails, marks the key Unsupported (T3). A config change does not clear the verdict. It only gives a key that differs from the stored one, so the next prewarm can start. The verdict itself clears only on install success (`clear_unsupported`, called from `install.rs`). The code comment says the verdict stops "paying the startup cost". > Inferred: on a slow machine, one-shot synthesis can continue until the next config change or reinstall.
- `retire_idle` reaches every engine. A one-shot run for one engine unloads the idle models of all other engines (T11). The [public engine doc](../../engines.md#resident-models) says only that a switch restarts "that engine's process". No code comment states the intent.
- Changing speed restarts the daemon for Kitten only. Its profile speed reaches the backend (`helpers.rs` `backend.speed`), so it sits in the args and in the key. Kale and tiny-voca templates carry `--speed {speed}`, but the backend gets no speed value. `build_args` drops the flag, so speed is not in their key. The public doc lists voice, engine, and GPU only.
- Abort during a stream drops the daemon (T7). The code comment says unread frames stay in the pipe. This matches the code. The next utterance starts cold.
- > Inferred: `shutdown` clears only pooled daemons. A daemon checked out for a stream is not in the pool. The wrapper exits when its stdin closes (`scripts/engines/copyspeech-kokoro.py` `serve`), so the child ends with the app.

## Open questions

- Does the Unsupported verdict need a time limit or a retry rule? (owner: engineering)
- Does `retire_idle` need to cover every engine, or only the engine that runs? (owner: engineering)
- Does the Engines page need a warm or cold state? (owner: product)

## See also

[Overview](README.md) · [Data](data.md) · [Flows](flows.md) · [Engine matrix](../../engines.md) · [Glossary](../../glossary.md)
