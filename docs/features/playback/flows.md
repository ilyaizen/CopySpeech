---
title: Playback – flows
owner: TBD
sources:
  - src-tauri/src/commands/tts/synthesis.rs
  - src-tauri/src/commands/tts/queued_gate.rs
  - src-tauri/src/commands/tts/jit.rs
  - src-tauri/src/commands/tts/helpers.rs
  - src-tauri/src/commands/playback.rs
  - src-tauri/src/abort.rs
  - src-tauri/src/speak_requests.rs
  - src-tauri/src/playback_signal.rs
  - src-tauri/src/audio_duck.rs
  - src-tauri/src/audio_route.rs
  - src-tauri/src/pulse.rs
  - src-tauri/src/control_server.rs
  - src-tauri/src/tts/cli.rs
  - src/lib/stores/playback-store.svelte.ts
  - src/lib/stores/playback/pcm-stream.ts
  - src/lib/stores/playback/fragment-queue.ts
  - src/lib/components/play-page.svelte
verified: deb7653
status: current
---

# Playback flows

Four flows cover the critical paths: first audio, transport control, abort, and engine failure. Each diagram names its code. Flow diagrams show the normal path first, then the failure branch.

## Speak request to first audio

A caller starts a reading with `speak_now` (Play page, tray, hotkey) or `speak_queued` (double copy, browser companion). Streamed audio starts on the first accepted PCM chunk. A batch branch covers engines and settings that cannot stream. The diagram follows `speak_now`; the table lists where `speak_queued` differs. The store emits `playback-started` when it creates the scheduler, before the prebuffer.

```mermaid
sequenceDiagram
    autonumber
    actor Caller as Caller
    participant Synth as synthesis.rs
    participant Engine as TTS engine
    participant Store as playback-store
    participant Device as Audio output
    participant Sig as playback_signal and audio_duck
    Caller->>Synth: speak_now with text
    Synth->>Synth: AbortScope begin, wait for queue, SynthesisGuard
    Synth-->>Store: synthesis-state-change true
    Synth->>Synth: queued_gate acquire, post-process
    Synth-->>Store: reading-started
    Synth->>Synth: cache lookup
    alt Streamed path
        Synth->>Engine: synthesize_streaming
        Engine-->>Synth: first PCM chunk
        Synth-->>Store: audio-stream-chunk with reading_id
        Store->>Store: StreamOwner accepts, create PcmStreamScheduler
        Store->>Sig: playback-started with reading_id
        Sig->>Sig: claim_audible, duck other apps
        Store->>Store: scheduler handleChunk, prebuffer 150 ms, start sources 30 ms later
        Store->>Device: start scheduled sources
        Note over Device,Store: First audio plays
        loop Later PCM chunks
            Engine-->>Synth: PCM chunk
            Synth-->>Store: audio-stream-chunk
            Store->>Store: scheduler handleChunk
        end
        Engine-->>Synth: last chunk
        Synth-->>Store: audio-stream-chunk with final true on the last fragment
        Store->>Store: markQueueComplete, finish when sources drain
    else Batch path
        Synth->>Engine: synthesize, whole fragment
        Engine-->>Synth: WAV bytes
        Synth-->>Store: audio-fragment-ready with full WAV
        Store->>Store: decode, render pitch and effect, set source
        Store->>Device: element play
        Store->>Sig: playback-started with null
    end
    Store->>Sig: playback-finished with reading_id
    Sig->>Sig: release_audible, restore ducked apps
```

| Step                    | Code                                                                                                                                                                             |
| ----------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Entry                   | `synthesis.rs:speak_now`, `speak_queued`, `speak_now_internal`, `speak_queued_internal`                                                                                          |
| Order in `speak_queued` | No `wait_for_queue`. Takes `queued_gate`, runs post-process, emits `reading-started`, emits `pagination:started`, then creates `SynthesisGuard` (`synthesis-state-change true`). |
| Scope and queue         | `abort.rs:AbortScope::begin_reading_for_request`, `synthesis.rs:wait_for_queue`, `helpers.rs:SynthesisGuard`, `queued_gate.rs:QueuedGate::acquire`                               |
| Streamed decision       | `synthesis.rs:allows_streaming_playback`. Needs streaming on, backend support, runtime ready, live effect or none, and speed 1.0                                                 |
| Stream emit             | `synthesis.rs:synthesize_streaming_and_emit`, `drain_chunk_stream`, `emit_audio_stream_chunk`                                                                                    |
| Stream feed             | `playback-store.svelte.ts:handleStreamChunk`, `_playStreamChunk`, `StreamOwner.accept`, `pcm-stream.ts:handleChunk`                                                              |
| Batch emit              | `synthesis.rs:emit_audio_fragment` (claims the owner), `playback-store.svelte.ts:handleFragmentReady`, `handleAudioReady`                                                        |
| Ducking                 | `playback_signal.rs:listen` (claims audible), `audio_duck.rs:listen` (duck and restore), `audio_route.rs:start` (keep the stream on the default sink on Linux)                   |

## Pause, resume, and seek

Control requests (`POST /pause`, `/resume`, `/seek`) and companion actions act only on the reading that owns the speakers. The control server waits up to 2 s for a reading to become the owner. In-app skips run in the webview with no Rust round trip.

```mermaid
sequenceDiagram
    autonumber
    actor Client as Companion or control client
    participant Ctl as control_server
    participant Own as owner gate
    participant Evt as Tauri events
    participant Store as playback-store
    Client->>Ctl: POST /pause with request_id
    Ctl->>Own: dispatch_to_owner, poll every 25 ms for up to 2 s
    alt Request is live and owns the speakers
        Own->>Evt: playback-pause under owner lock
        Evt->>Store: pausePlayback
        Store->>Store: stream ctx.suspend, or element pause
        Note over Store: While paused, the JIT gate holds the next fragment
        Ctl-->>Client: ok true, outcome paused
    else Not live, or not the owner in time
        Ctl-->>Client: ok true, outcome not_playing
    end
    Client->>Ctl: POST /resume with request_id
    Ctl->>Own: dispatch_to_owner
    Own->>Evt: playback-resume
    Evt->>Store: resumePlayback
    Store->>Store: stream ctx.resume, or batch playAudio
    Client->>Ctl: POST /seek with request_id and delta_ms
    Ctl->>Own: dispatch_to_owner
    Own->>Evt: playback-seek with delta_ms
    Evt->>Store: seekBy, then skipForward or skipBackward
    alt Streamed reading
        Store->>Store: PcmStreamScheduler rebuilds from its history
    else Batch reading
        Store->>Store: element currentTime after 120 ms silence
    end
    Ctl-->>Client: ok true, outcome seeked
```

| Step              | Code                                                                                                                                                  |
| ----------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| Route and wait    | `control_server.rs` pause, resume, and seek branches. `speak_requests.rs:dispatch_to_owner`, `CONTROL_OWNER_WAIT` (2 s), `CONTROL_OWNER_POLL` (25 ms) |
| Emit              | `commands/playback.rs:emit_playback_pause`, `emit_playback_resume`, `emit_playback_seek`                                                              |
| Store handlers    | `playback-store.svelte.ts:pausePlayback`, `resumePlayback`, `seekBy`, `skipForward`, `skipBackward`                                                   |
| Scheduler         | `pcm-stream.ts:pause`, `resume`, `skipForward`, `skipBackward`, `_rebuildFrom`                                                                        |
| Batch seek gap    | `SEEK_GAP_MS` (120 ms) in `playback-store.svelte.ts`                                                                                                  |
| Hold while paused | `jit.rs:JitWaiter::observe` with the paused progress from `playback_signal.rs:current_progress`                                                       |

## Stop or abort mid-synthesis

The Stop button stops the webview first, then calls the abort command. Scoped stops from the control server use the request registry. Both paths end the reading's synthesis without emitting more audio.

```mermaid
sequenceDiagram
    autonumber
    actor User
    participant Page as Play page
    participant Store as playback-store
    participant Abort as abort.rs
    participant Cli as TTS process
    participant Synth as synthesis.rs
    participant Ctl as control_server
    User->>Page: press Stop
    Page->>Store: handleStop
    Store->>Store: bump generation, clear queue and held runs
    Store->>Store: pause element, emit playback-finished
    Page->>Abort: invoke abort_synthesis
    Abort->>Cli: kill active process
    Abort->>Abort: ABORT_GENERATION increments
    Abort-->>Store: synthesis-state-change false
    Abort-->>Store: synthesis-aborted and playback-stop
    Store->>Store: handleStop runs again for each event
    Synth->>Synth: scope aborted, return without emit
    Synth-->>Store: synthesis-state-change false from SynthesisGuard drop
    alt Scoped stop from a control request
        Ctl->>Ctl: POST /stop with request_id, cancel under owner lock
        Ctl-->>Store: playback-stop when the request owns playback
        Ctl-->>Store: playback-reading-dropped with reading_id, only when the request has a reading
        Synth->>Synth: request scope cancelled, no more emit
    end
```

| Step                   | Code                                                                                                                                                    |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Webview stop           | `play-page.svelte:handleStop`, `playback-store.svelte.ts:handleStop`                                                                                    |
| Abort command          | `commands/playback.rs:abort_synthesis`, `abort.rs:do_abort_synthesis`                                                                                   |
| Process and generation | `tts/cli.rs:kill_active_process`, `abort.rs:ABORT_GENERATION`                                                                                           |
| Synthesis end          | `AbortScope::aborted`, `synthesize_async` (returns empty bytes), `speak_now_internal` (returns Ok)                                                      |
| Scoped stop            | `control_server.rs` stop branch, `speak_requests.rs:cancel`, `commands/playback.rs:stop_all_audio`, `playback-store.svelte.ts` reading-dropped listener |

The control body has `ok`, `request_id`, and `outcome` (`paused`, `resumed`, `seeked`, or `not_playing`). It has no `applied` field (`control_server.rs` `control_body`).

One Stop press runs `handleStop` three times: once from the page, then once for `synthesis-aborted` and once for `playback-stop` (`playback-store.svelte.ts` listeners). Each run emits `playback-finished` (`emitPlaybackFinished`).

> Inferred: Rust release and duck restore are safe to repeat, so the extra runs do no harm.

## Engine failure during playback

Two failure branches exist. A streamed reading fails mid-stream, or a batch section fails after retries. Both end playback for that reading. Buffered audio from earlier fragments still plays in the batch branch.

```mermaid
sequenceDiagram
    autonumber
    participant Engine as TTS engine
    participant Synth as synthesis.rs
    participant Store as playback-store
    participant Sig as playback_signal and audio_duck
    alt Streamed reading fails mid-stream
        Engine-->>Synth: Failed chunk
        Synth->>Synth: drain_chunk_stream returns an error
        Synth-->>Store: playback-stream-failed with reading_id and session_id
        Synth-->>Store: reading-failed, paginated and queued readings only
        Store->>Store: StreamOwner.fail stops this reading only
        Store->>Sig: playback-finished with reading_id
        Store->>Store: drain held runs, then batch queue
    else Batch section fails
        Synth->>Engine: attempt 1
        Engine-->>Synth: transient error
        Synth->>Synth: wait 500 ms, then retry
        Synth->>Engine: attempt 2
        Engine-->>Synth: transient error
        Synth->>Synth: wait 1000 ms, then retry
        Synth->>Engine: attempt 3
        Engine-->>Synth: error
        Synth-->>Store: reading-failed with message and reading_id
        Store->>Store: set error, markTerminal
        Store->>Store: buffered fragments finish
        Store->>Sig: playback-finished with reading_id
    end
```

| Step            | Code                                                                                                                                          |
| --------------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| Stream failure  | `synthesis.rs:drain_chunk_stream` (`Failed` item), `synthesize_streaming_and_emit` emits `playback-stream-failed` unless the scope is aborted |
| Section failure | `synthesis.rs:report_section_failure` emits `reading-failed` with the reading id                                                              |
| Retry           | `synthesis.rs:synthesize_async` (500 ms base), `retry_synthesis` (3 attempts, `retry_delay * (attempt + 1)`), `transient_synthesis_error`     |
| Store, stream   | `playback-store.svelte.ts:handleStreamFailed`, `StreamOwner.fail`, `_stopFailedOwner`                                                         |
| Store, batch    | `playback-store.svelte.ts` reading-failed listener, `fragment-queue.ts:markTerminal`                                                          |

> Inferred: A single-fragment `speak_now` with streaming returns its error to the invoke caller only. It emits `playback-stream-failed` but no `reading-failed`, because `speak_now_internal` propagates the error with `?` and skips `report_section_failure`. The Play page must show that error itself. It is not reproduced.

## Open questions

- What first-audio latency is acceptable? Targets are TBD. See [NFR](../../architecture/nfr.md). (owner: TBD)
- Is the 2 s owner wait (`CONTROL_OWNER_WAIT`) the intended bound? (owner: TBD)
- Does a single-fragment streamed failure need a `reading-failed` event too? (owner: TBD)
- Does one Stop press need to run `handleStop` three times? (owner: TBD)

## See also

[README](README.md) · [Data](data.md) · [States](states.md) · [Glossary](../../glossary.md)
