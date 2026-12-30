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
  - src-tauri/src/bluetooth.rs
  - src-tauri/src/commands/tts/helpers.rs
  - src-tauri/src/commands/tts/queued_gate.rs
  - src-tauri/src/commands/tts/synthesis/render.rs
  - src-tauri/src/main.rs
  - src-tauri/src/post_process/mod.rs
  - src/lib/components/global-player.svelte
  - src/lib/components/play-page.svelte
  - src/lib/stores/playback/analyser.ts
  - src/lib/stores/playback/effects/live.ts
  - src/lib/stores/playback/time-stretch.ts
  - src/lib/stores/synthesis-store.svelte.ts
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

## Implicit machines

Static reading at c42b01a. The sections above were marked verified at deb7653 and are not re-verified here. Full catalog: [implicit state machines](../implicit-state-machines.md).

### Play page intent and restore

#### PB-01 Global binding

Status: undocumented.
Initial state: Detached.
Transitions:

- Mount -> element bound; setup [Tauri] shares the registration promise.
- Failure -> registered and late callbacks unwound; logs and allows retry.
- Destroy -> stops, invalidates lifecycle, unlistens even pending results and detaches.
- Reactive tray send -> best effort, not an acknowledgement state.

Effects: Element binding is installed on mount; tray sends remain best effort.
Reset and error: Failure unwinds registered and late callbacks, logs and allows retry; destroy invalidates lifecycle and detaches.
Code: `src/lib/components/global-player.svelte:7-30`; `src/lib/stores/playback-store.svelte.ts:1893-1921`; `src/lib/stores/playback-store.svelte.ts:2173-2218`.
Docs: `docs/features/playback/states.md § Playback view (webview)` (view diagram omits binding).

#### PB-03 Play settings barrier

Status: undocumented.
Initial state: Unloaded.
Transitions:

- Fetch [latest, mounted, clean] -> baseline installed.
- Initial fetch failure -> mock baseline plus error.
- Tracked change -> debounce -> serialize snapshot -> write [different from last success].
- Generate -> flushes first or returns error.
- Destroy -> cancels timer and attempts dirty write.

Effects: The write is skipped when the snapshot equals the last success; destroy attempts a dirty write.
Reset and error: Initial failure falls back to mock plus error; serialization failure logs without poisoning the tail.
Code: `src/lib/components/play-page.svelte:297-375`; `src/lib/components/play-page.svelte:386-410`; `src/lib/components/play-page.svelte:636-652`; `src/lib/components/play-page.svelte:553-565`.
Docs: `docs/features/playback/data.md:57-66` (dictionary only describes values).

#### PB-04 Restore into Play

Status: undocumented.
Initial state: No selection.
Transitions:

- Mount [reading parameter and history effective] -> look up or show missing.
- Match -> resets prior content identity and error, restores text then profile, persists before optional fresh generation.
- Failure -> text retained with error.
- Reading-started [not generating] -> replaces input.

Effects: Restore persists before any optional fresh generation; reading-started overwrites the edit buffer.
Reset and error: Failure keeps text with error; prior identity and error are reset on match.
Code: `src/lib/components/play-page.svelte:581-632`.
Docs: `docs/features/history-cache/data.md:127-133` (replay events do not describe edit-buffer recovery).
Note: Primary for the replay-restore lifecycle; HS-15 (catalog only) maps here.

### Batch load, seek and stop fence

#### PB-10 Session seek target

Status: undocumented.
Initial state: None.
Transitions:

- Absolute seek [valid index/time, matching processing batch] -> updates current load or seeks element.
- Retained other target -> invalidates generation and activates.
- Missing target -> remembered until matching arrival retries.
- Wrong session -> ignored; session change/finish -> clears.

Effects: A deferred target parks a seek until the matching fragment arrives.
Reset and error: Session change or finish clears; wrong session ignored.
Code: `src/lib/stores/playback-store.svelte.ts:580-582`; `src/lib/stores/playback-store.svelte.ts:1221-1229`; `src/lib/stores/playback-store.svelte.ts:1771-1799`; `src/lib/stores/playback-store.svelte.ts:1254-1258`.
Docs: `docs/features/playback/flows.md:118-127` (relative flow lacks deferred target).
Note: Primary owner of the deferred/parked seek target; BR-16 (catalog only) and BR-17 (catalog only) map here.

### Rendered URL, lookahead and replay memory

#### PB-06 Rendered URL cache

Status: undocumented.
Initial state: Empty.
Transitions:

- Build [matching pitch/effect] -> reuse.
- Build miss -> revokes old entry; uses raw bytes [unity/no effect], else renders decoded audio.
- Invalidated generation -> empty result.
- Render error -> follows batch catch.
- New audio or teardown -> revokes.

Effects: Matching pitch/effect reuses a URL; miss revokes the prior object URL before rendering.
Reset and error: Invalidated generation yields an empty result; render errors follow the batch catch.
Code: `src/lib/stores/playback-store.svelte.ts:861-937`; `src/lib/stores/playback-store.svelte.ts:1123-1145`; `src/lib/stores/playback-store.svelte.ts:2201-2215`; `src/lib/stores/playback-store.svelte.ts:1164-1172`.
Docs: `docs/features/playback/flows.md:69-72` (flow mentions render only).

#### PB-07 Lookahead slot

Status: undocumented.
Initial state: Empty.
Transitions:

- Speculate [playing, next, context, not loading/streaming] -> promise.
- Take [index, generation, pitch, effect match] -> transfers URL; mismatch discards; rejection falls back to demand.
- Stop/finish -> drops even unresolved results via deferred revocation.

Effects: Speculation fills one slot; a mismatched or rejected entry is dropped and demand synthesis resumes.
Reset and error: Mismatch discards; rejection falls back to demand; deferred revocation on stop/finish.
Code: `src/lib/stores/playback-store.svelte.ts:589-607`; `src/lib/stores/playback-store.svelte.ts:938-1024`; `src/lib/stores/playback-store.svelte.ts:1249-1257`; `src/lib/stores/playback-store.svelte.ts:1641-1644`.
Docs: `docs/features/playback/states.md § Playback view (webview)` (diagram skips speculation).

#### PB-08 Replay and rewind memory

Status: undocumented.
Initial state: Empty.
Transitions:

- Index zero -> replaces corpus; later unique indices -> append.
- End -> retains bounded rewind; previous -> pops; seek -> rebuilds slices [missing -> null].
- Replay [count equals first total] -> repopulates and resets terminal/wait; else -> store tries current URL.
- Clear -> retains corpus; reset -> erases.

Effects: Rewind memory is bounded and rebuilt from slices; clear keeps the corpus.
Reset and error: Missing slice maps to null; reset erases corpus; docs cover forward only.
Code: `src/lib/stores/playback/fragment-queue.ts:58-73`; `src/lib/stores/playback/fragment-queue.ts:143-160`; `src/lib/stores/playback/fragment-queue.ts:198-215`; `src/lib/stores/playback/fragment-queue.ts:237-278`; `src/lib/stores/playback-store.svelte.ts:1603-1622`.
Docs: `docs/features/playback/states.md § Playback view (webview)`.

### Terminal attribution, context and analyser

#### PB-14 Context lifetime

Status: undocumented.
Initial state: Absent.
Transitions:

- Idle warmup [same lifecycle] or demand -> creates.
- Idle timer [still idle, non-Linux] -> marks parked and suspends.
- Reading [not paused] -> cancels timer and resumes parked/suspended.
- Suspend -> fire-and-forget; awaited resume failure -> follows load catch.
- Teardown -> cancels and closes.

Effects: Parked/suspended context is a lifecycle the loading flag does not model.
Reset and error: Resume failure follows load catch; teardown cancels and closes; loading flag does not model parking.
Code: `src/lib/stores/playback-store.svelte.ts:1026-1119`; `src/lib/stores/playback-store.svelte.ts:1144-1175`; `src/lib/stores/playback-store.svelte.ts:2181-2210`.
Docs: `docs/features/playback/states.md § Playback view (webview)`.

#### PB-15 Analyser wiring

Status: undocumented.
Initial state: Unwired.
Transitions:

- Setup once -> creates media source/analyser.
- Start -> sets wanted.
- Loop [wired and consumer enabled] -> gate refresh reevaluates.
- Stop -> cancels; destroy -> releases.

Effects: Analyser wiring is established once and released on destroy.
Reset and error: Setup throws into load catch; no separate analyser state in the diagram.
Code: `src/lib/stores/playback/analyser.ts:37-90`; `src/lib/stores/playback/analyser.ts:112-133`; `src/lib/stores/playback-store.svelte.ts:1148-1156`; `src/lib/stores/playback-store.svelte.ts:2188-2189`; `src/lib/stores/playback-store.svelte.ts:1169-1172`.
Docs: `docs/features/playback/states.md § Playback view (webview)`.

### PCM playout, seek debt and rate

#### PB-17 Stream seek debt

Status: undocumented.
Initial state: Zero.
Transitions:

- Backward [started with history] -> rebuilds from retained media.
- Forward beyond available or before start -> accrues wall debt.
- Output -> trims or drops frames until repaid; fully skipped sealed drain -> can complete.
- Invalid delta -> ignored; stop -> resets.

Effects: Wall debt models upcoming audio that must be skipped or trimmed.
Reset and error: Invalid deltas ignored; stop resets; seek flow lacks future debt.
Code: `src/lib/stores/playback/pcm-stream.ts:311-418`; `src/lib/stores/playback/pcm-stream.ts:584-620`; `src/lib/stores/playback/pcm-stream.ts:680-699`.
Docs: `docs/features/playback/flows.md:118-136`.

#### PB-18 Rate rescheduling

Status: undocumented.
Initial state: Initial scheduler rate.
Transitions:

- Change [positive finite product, changed positive inputs] -> pulls future native chunks back, adjusts offset and schedules again [started].
- Invalid or no change -> ignored.
- Format change -> replaces stretcher; fragment seam -> flushes.

Effects: Rate change reschedules already-queued native chunks.
Reset and error: Invalid/no change ignored; fragment seam flushes; config fields do not describe rescheduling.
Code: `src/lib/stores/playback/pcm-stream.ts:253-286`; `src/lib/stores/playback/pcm-stream.ts:632-671`.
Docs: `docs/features/playback/data.md:57-66`.

### Stretch pipeline and effects tail

#### PB-19 Stretch pipeline

Status: undocumented.
Initial state: Fresh.
Transitions:

- Push [nonempty] -> bypass or feed/drain; no output yet -> null.
- Flush -> pads and caps to owed frames, resets even on bypass; nothing owed -> null.
- Batch wrapper -> scopes processing to buffer.

Effects: DSP state is retained across pushes; flush caps its output to the owed frame count, then resets the counters.
Reset and error: Flush resets; nothing owed yields null; flow lacks retained DSP state.
Code: `src/lib/stores/playback/time-stretch.ts:182-277`; `src/lib/stores/playback/time-stretch.ts:319-339`.
Docs: `docs/features/playback/flows.md:69-72`.

#### PB-20 Live radio tail

Status: undocumented.
Initial state: Constructed with pending samples.
Transitions:

- Start once -> starts wobble.
- Samples arriving [started] -> start sounds; [finished] -> click only; [disposed] -> ignored.
- Fetch/decode failure -> null sample cached per context.
- Finish -> stops static, clicks and arms disposal; stop -> disposes immediately, cancels timer and disconnects.

Effects: Radio tail samples are state-gated per context.
Reset and error: Failed fetch/decode caches null; finish arms disposal; stop disposes; effect settings omit tail.
Code: `src/lib/stores/playback/effects/live.ts:46-65`; `src/lib/stores/playback/effects/live.ts:156-204`; `src/lib/stores/playback-store.svelte.ts:1341-1355`; `src/lib/stores/playback-store.svelte.ts:1649-1650`.
Docs: `docs/features/playback/data.md:63-66`.

### Synthesis admission and cancellation

#### SY-03 Turn pressure

Status: undocumented.
Initial state: Free, flush false.
Transitions:

- Acquire [even uncontended] -> sets flush before lock.
- Polling holder [flush] -> submits without waiting for lead.
- Acquisition -> clears bit; drop -> releases mutex.
- Render [busy] -> refuses without requesting flush.

Effects: Multiple waiters share one bit, not a count; first acquisition can clear pressure for others.
Reset and error: Acquisition clears the bit; drop releases the mutex; render busy refuses without flush.
Code: `src-tauri/src/commands/tts/queued_gate.rs:22-59`; `src-tauri/src/commands/tts/queued_gate.rs:74-90`; `src-tauri/src/commands/tts/synthesis.rs:1762-1784`; `src-tauri/src/commands/tts/synthesis/render.rs:45-50`.
Docs: `docs/features/playback/README.md:50-80` (JIT overview lacks waiter multiplicity and reset semantics).

#### SY-05 Busy projection

Status: undocumented.
Initial state: False.
Transitions:

- Guard creation -> atomic true, tray refresh and boolean event.
- Drop including errors -> false, without speaker transfer.
- Immediate guard -> precedes turn; queued guard -> follows queue setup.
- Latent store [Tauri setup] -> mirror last event; outside Tauri or setup failure -> null, no resync.

Effects: Overlapping guards can reset early; the playback view is not this non-counted producer or dormant subscriber.
Reset and error: Emit failure warns; outside Tauri or setup failure leaves null with no resync; no setup caller found in src.
Code: `src-tauri/src/commands/tts/helpers.rs:13-53`; `src-tauri/src/commands/tts/synthesis.rs:1425-1437`; `src-tauri/src/commands/tts/synthesis.rs:2425-2439`; `src/lib/stores/synthesis-store.svelte.ts:4-23`.
Docs: `docs/features/playback/states.md § Playback view (webview); § Findings: state mismatches`.
Note: Primary for the synthesis busy bit projected to tray; IN-12 (catalog only) maps here.

#### SY-09 Post-process eligibility and return

Status: partial.
Initial state: Original text.
Transitions:

- Gate [enabled, requested, length or explicit override, experimental and compatible] -> early HUD and await provider.
- Skip or failure or preserve mismatch -> original; success -> class-specific sanitization.
- Immediate -> rechecks abort before reading-started; queued -> emits directly after await, even if stop intervened.

Effects: Explicit `SkipReason` (`Disabled`, `NotRequested`, `TooShort`, `ExperimentalOff`, `Unsupported`); queued passes false.
Reset and error: Skip/failure/preserve-mismatch fall back to original; queued emission is not rechecked against stop.
Code: `src-tauri/src/commands/tts/synthesis.rs:1462-1504`; `src-tauri/src/commands/tts/synthesis.rs:2355-2386`; `src-tauri/src/post_process/mod.rs:181-227`; `src-tauri/src/post_process/mod.rs:248-305`; `src-tauri/src/post_process/mod.rs:252-259`.
Docs: `docs/features/text-preparation/flows.md:70-131` (fallback documented, not cancellation window or HUD ordering).

#### SY-11 File commit

Status: undocumented.
Initial state: Audio in memory.
Transitions:

- Save [non-WAV] -> adjust WAV suffix and convert; otherwise -> copy bytes.
- Write -> remove old sidecar -> optionally write new captions.
- Conversion or write error -> propagates.
- Metadata failure -> warns without rolling audio back.

Effects: Partial file success is possible; the old sidecar is removed before optional new captions.
Reset and error: Conversion/write errors propagate; metadata failure warns without rollback.
Code: `src-tauri/src/commands/tts/synthesis.rs:2090-2134`.
Docs: `docs/features/playback/flows.md:30-89` (playback handoff does not specify partial file success).

### Audio ducking, routing, Bluetooth and desktop stop

#### DT-18 Bluetooth reservation

Status: undocumented.
Initial state: Empty Linux ACTIVE.
Transitions:

- Reserve [default starts bluez_] -> replace ID and abort old task; false -> leaves prior slot.
- Play [valid WAV and matching unused ID] -> paplay task with piped input; stale/duplicate -> rejected.
- Invalid WAV -> returns before task; matching stop -> takes slot and aborts; completion -> invokes ID-scoped cleanup even on child error.

Effects: Bluetooth sink example is not native transport documentation.
Reset and error: Matching stop takes slot and aborts; completion cleans up even on child error.
Code: `src-tauri/src/main.rs:255-261`; `src-tauri/src/bluetooth.rs:13-34`; `src-tauri/src/bluetooth.rs:35-92`.
Docs: `docs/features/playback/data.md:95-97`.

#### DT-19 Bluetooth playback handoff

Status: undocumented.
Initial state: Element path.
Transitions:

- Play [Tauri Linux blob and context] -> provisional native owner -> reserve, decode rendered URL, trim offset, stretch speed, encode WAV.
- Dispatch synthetic play before completion; current success -> advances queue.
- Unavailable/preparation failure -> element; rejected play -> retry element then stop/report on failure.
- Superseded callbacks -> ignored.

Effects: Caption position prefers native clock but activity still tests element readiness; no native clock or fallback branch in docs.
Reset and error: Rejected play retries element then stops/reports; superseded callbacks ignored.
Code: `src/lib/stores/playback-store.svelte.ts:811-829`; `src/lib/stores/playback-store.svelte.ts:1495-1570`; `src/lib/stores/playback-store.svelte.ts:1573-1601`.
Docs: `docs/features/captions-hud/states.md § Caption clock`; `docs/features/playback/README.md:44-46`.
Note: Secondary for the Bluetooth reservation slot (DT-18 canonical); DT-19 owns the rendered-audio handoff and element fallback.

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
