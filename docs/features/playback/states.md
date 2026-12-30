---
title: Playback – states
owner: TBD
sources:
  - src-tauri/src/fragment_queue.rs
  - src-tauri/src/speak_requests.rs
  - src-tauri/src/abort.rs
  - src-tauri/src/commands/queue.rs
  - src-tauri/src/commands/playback.rs
  - src-tauri/src/commands/tts/synthesis.rs
  - src-tauri/src/audio/player.rs
  - src/lib/stores/playback-store.svelte.ts
  - src/lib/stores/playback/fragment-queue.ts
  - src/lib/stores/playback/pcm-stream.ts
verified: deb7653
status: current
---

# Playback states

Playback has three state views. Each lives in a different place: the Rust control request registry, the Rust queue, and the webview store. No single enum covers them. The findings at the end list where the views disagree.

## Queue status (Rust)

`QueueStatus` has four values: `Idle`, `Playing`, `Paused`, and `Stopped` (`src-tauri/src/fragment_queue.rs:QueueStatus`). The status is an atomic value. Only `clear` and `stop` have a production caller, through `speak_queued_internal` and `commands/queue.rs:stop_queue`. Edges marked "no caller" have no call in `src-tauri/src` or the frontend.

```mermaid
stateDiagram-v2
    [*] --> Idle
    Idle --> Playing : start, no caller
    Stopped --> Playing : start, no caller
    Playing --> Paused : pause, no caller
    Paused --> Playing : resume, no caller
    Idle --> Stopped : stop_queue, no frontend caller
    Playing --> Stopped : stop_queue, no frontend caller
    Paused --> Stopped : stop_queue, no frontend caller
    Stopped --> Idle : clear
    Playing --> Idle : clear
    Paused --> Idle : clear
```

| From                  | To      | Trigger                                          | Guard             | Code                                                            | Production caller  |
| --------------------- | ------- | ------------------------------------------------ | ----------------- | --------------------------------------------------------------- | ------------------ |
| Any                   | Idle    | `clear` at the start and end of a queued reading | None              | `fragment_queue.rs:clear`, `synthesis.rs:speak_queued_internal` | Yes                |
| Idle, Playing, Paused | Stopped | `stop` through the stop command                  | None              | `fragment_queue.rs:stop`, `commands/queue.rs:stop_queue`        | No frontend caller |
| Idle, Stopped, Paused | Playing | `start`                                          | Queue not empty   | `fragment_queue.rs:start`                                       | No                 |
| Playing               | Paused  | `pause`                                          | Status is Playing | `fragment_queue.rs:pause`                                       | No                 |
| Paused                | Playing | `resume`                                         | Status is Paused  | `fragment_queue.rs:resume`                                      | No                 |

## Control request phase (Rust)

Control requests carry a caller `request_id` (`speak_requests.rs:Registry`). The phase enum is `Phase` with values `Live`, `Finished`, and `Cancelled` (`speak_requests.rs:41`). A request also has a reading id. The reading id stays empty until the reading's abort scope begins (`abort.rs:begin_reading_for_request_at_generation`).

```mermaid
stateDiagram-v2
    [*] --> Live : register new id
    [*] --> Cancelled : cancel before register
    Live --> Cancelled : scoped stop
    Live --> Finished : speak returns
    Cancelled --> Cancelled : register again, refused
    Finished --> Finished : cancel, already finished
    Finished --> [*] : pruned
    Cancelled --> [*] : pruned
```

| From                | To        | Trigger                                                   | Guard                                                                        | Code                                                                            |
| ------------------- | --------- | --------------------------------------------------------- | ---------------------------------------------------------------------------- | ------------------------------------------------------------------------------- |
| (new)               | Live      | `POST /speak` with a new id                               | Id is unused                                                                 | `speak_requests.rs:Registry::register`                                          |
| (new)               | Cancelled | `POST /stop` before the speak arrives                     | Id is unknown. The tombstone reports `preempted`                             | `Registry::cancel`, unknown-id branch                                           |
| Live                | Cancelled | `POST /stop` with the id                                  | Phase is Live. `stopped_playback` is true when the reading owns the speakers | `Registry::cancel`, `speak_requests.rs:cancel`, `control_server.rs` scoped stop |
| Live                | Finished  | The speak returns                                         | Phase is Live                                                                | `speak_requests.rs:Ticket::drop`, `Registry::finish`                            |
| Cancelled           | Cancelled | `POST /speak` with the same id                            | None                                                                         | `Registry::register` returns `Cancelled`                                        |
| Finished, Cancelled | (removed) | 15 min after the last touch, or past 1024 settled entries | Phase is not Live                                                            | `Registry::prune`                                                               |

## Playback view (webview)

The store exposes `isPlaying`, `isPaused`, `isSynthesizing`, and `isLoadingAudio` (`playback-store.svelte.ts:PlaybackStore`, the class fields). The diagram shows the playback part of the view. `isSynthesizing` runs in parallel, as described below the table.

```mermaid
stateDiagram-v2
    [*] --> Idle
    Idle --> Loading : batch fragment arrives
    Idle --> Playing : first stream chunk accepted
    Loading --> Playing : element onplay
    Playing --> Paused : pausePlayback
    Paused --> Playing : resumePlayback
    Playing --> Loading : fragment ends, next queued
    Playing --> Between : fragment ends, next not received
    Between --> Loading : next fragment arrives
    Between --> Idle : markTerminal or queue complete
    Playing --> Idle : queue complete or stream drained
    Playing --> Idle : stream failed for audible reading
    Loading --> Idle : handleStop or decode failure
    Playing --> Idle : handleStop
    Paused --> Idle : handleStop
    Between --> Idle : handleStop
```

| From                              | To      | Trigger                                                     | Guard                             | Code                                                                                                      |
| --------------------------------- | ------- | ----------------------------------------------------------- | --------------------------------- | --------------------------------------------------------------------------------------------------------- |
| Idle                              | Loading | `audio-fragment-ready` for a batch fragment                 | Queue idle                        | `handleFragmentReady` to `_activateFragment` (`playback-store.svelte.ts`), then `handleAudioReady`        |
| Idle                              | Playing | First `audio-stream-chunk` of a reading with no scheduler   | `StreamOwner.accept` returns true | `handleStreamChunk`, `_playStreamChunk` sets `isPlaying` and emits `playback-started` with the reading id |
| Loading                           | Playing | Audio element `onplay`                                      | None                              | `setAudioElement`. Sets `isPlaying`, clears `isPaused`, emits `playback-started` with `null`              |
| Playing                           | Paused  | `playback-pause` event or companion pause                   | `isPlaying` true and not paused   | `pausePlayback`. The scheduler calls `ctx.suspend`. The element calls `pause`                             |
| Paused                            | Playing | `playback-resume` event or companion resume                 | `isPaused` true                   | `resumePlayback`. Batch path calls `playAudio`                                                            |
| Playing                           | Loading | Fragment ends and the next one is queued                    | Queue has a next fragment         | `onended`, then `handleFragmentEnded`, then `processNext`, then `_activateFragment`                       |
| Playing                           | Between | Fragment ends and the next one is missing                   | Queue sets `waitingForNext`       | `handleFragmentEnded`. `onpause` sets `isPlaying` to false (see finding 2)                                |
| Between                           | Loading | Next `audio-fragment-ready` arrives                         | `waitingForNext`                  | `enqueue`, then `processNext`                                                                             |
| Between                           | Idle    | Reading fails or the browser cancels, or synthesis finishes | Queue waiting                     | `markTerminal`, then `onQueueComplete`, then `finishPlayback`                                             |
| Playing                           | Idle    | Queue completes or the stream scheduler drains              | None                              | `finishPlayback` through `onQueueComplete` or the scheduler `onComplete`                                  |
| Playing                           | Idle    | `playback-stream-failed` for the audible reading            | `StreamOwner.fail` returns true   | `handleStreamFailed`, then `_stopFailedOwner`                                                             |
| Loading, Playing, Paused, Between | Idle    | `playback-stop`, `synthesis-aborted`, Stop button, teardown | None                              | `handleStop`. It emits `playback-finished` every time                                                     |
| Loading                           | Idle    | Decode or render throws                                     | None                              | `handleAudioReady` catch, then `handleStop`                                                               |

Flags that run beside the playback states:

- `isSynthesizing` follows `synthesis-state-change` (`_registerListeners`). It can be true while another reading plays.
- `isLoadingAudio` is true during decode, render, and context resume. It can overlap with `isPlaying`.
- `_streamStopped` and `_stoppedReadingId` form the stop gate. `handleStop` sets them, and `handleStreamChunk` reads them.
- `_readingFailure` keeps the failure text for the terminal report, so the finish reports `error`.
- Held streamed readings (`StreamOwner`) wait without changing these flags.

> Inferred: The stream path sets `isPlaying` when the scheduler starts, before the prebuffer finishes. The first sample is not yet audible then. The prebuffer is 150 ms (`pcm-stream.ts:PREBUFFER_SECONDS`).

## Findings: state mismatches

These findings describe behavior in the code. Each one needs a runtime check before anyone changes code.

1. **Speaker owner timing differs by path.** Batch readings claim the owner when Rust emits each fragment (`synthesis.rs:emit_audio_fragment`, `speak_requests::claim_playback`). Streamed readings claim it when the webview creates the scheduler (`playback-store.svelte.ts:_playStreamChunk`, `emitPlaybackStarted`). Batch `playback-started` carries `reading_id: null` (`setAudioElement`). A queued batch reading can take the owner while an earlier reading still plays. Scoped pause, resume, seek, or stop for the audible reading then answers `not_playing` or skips the stop.
   > Inferred: This follows from the code paths above. It is not reproduced.
2. **A pause between fragments is dropped.** At the end of a fragment, `onpause` sets `isPlaying = !el.ended` (`setAudioElement`). `el.ended` is true there, so `isPlaying` becomes false while the queue still processes. `pausePlayback` returns early when `isPlaying` is false.
   > Inferred: Browsers fire `pause` with `ended` set at the end of media. It is not reproduced.
3. **The stop gate names only the audible reading.** `handleStop` takes its id from `owner.readingId ?? _batchReadingId`. A reading that has emitted but not become audible has no id there. Its later chunk clears `_streamStopped` and plays (`handleStreamChunk`). In Rust, the streamed emit checks the abort generation before it emits, with no owner lock (`synthesis.rs`, closure before `emit_audio_stream_chunk`). `do_abort_synthesis` emits `playback-stop` without the owner lock (`abort.rs`). A chunk can land after the stop in the gap between check and emit.
   > Inferred: The window is narrow. It is not reproduced.
4. **The Rust queue status never shows Playing or Paused.** `start`, `pause`, and `resume` have no production caller (`fragment_queue.rs`). Playback state sits in the webview. `get_queue_state` returns `Idle` during playback. It has no frontend caller.
5. **The Rust player always reports idle.** No code in `src-tauri/src` sends `AudioCommand::Play` or `PlayStreaming` (`audio/player.rs`). The sink is never created, so `get_playback_state` returns both flags false. This is verified by search.
6. **The PCM idle fallback never fires.** `handleFragmentEnd` arms the 2 s timer (`pcm-stream.ts:IDLE_COMPLETE_MS`). Its only caller is the final-marker branch of `handleChunk`, which calls `markQueueComplete` right after and clears the timer. The comment in `handleFragmentEnd` describes multi-fragment gaps, which this code does not cover.

## Open questions

- Does the Rust queue status need to follow playback, or can it go? (owner: TBD)
- Does a stop need to name queued readings that have not become audible? (owner: TBD)
- Is a pause between fragments meant to hold the reading? (owner: TBD)
- Which owner do scoped controls use: the one at emit time or the one at audible time? (owner: TBD)

## See also

[README](README.md) · [Data](data.md) · [Flows](flows.md) · [Glossary](../../glossary.md)
