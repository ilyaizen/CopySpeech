---
title: Playback – README
owner: TBD
sources:
  - src-tauri/src/commands/tts/synthesis.rs
  - src-tauri/src/commands/tts/queued_gate.rs
  - src-tauri/src/commands/tts/jit.rs
  - src-tauri/src/commands/tts/helpers.rs
  - src-tauri/src/commands/playback.rs
  - src-tauri/src/commands/queue.rs
  - src-tauri/src/fragment_queue.rs
  - src-tauri/src/speak_requests.rs
  - src-tauri/src/abort.rs
  - src-tauri/src/control_server.rs
  - src-tauri/src/audio/**
  - src-tauri/src/audio_duck.rs
  - src-tauri/src/playback_signal.rs
  - src/lib/stores/playback-store.svelte.ts
  - src/lib/stores/playback/**
  - src/lib/effects-gate.ts
  - src/lib/components/global-player.svelte
  - src/lib/components/play-page.svelte
  - src/lib/components/effects-page.svelte
  - src/routes/+page.svelte
  - src/routes/effects/+page.svelte
verified: deb7653
status: current
---

# Playback

Playback turns a speak request into sound. It covers synthesis orchestration, streamed and batch audio, the fragment queue, transport controls, speed, pitch, volume, effects, abort, ducking (Windows and Linux), default-sink routing on Linux, and the signals that other parts read.

Captions and the HUD, history and the speech cache, and the TTS engines have their own features. See [Depends on and used by](#depends-on-and-used-by).

## What it does

- Speaks one reading from the Play page, the hotkey, the tray, double copy, the browser companion, or the control server.
- Streams PCM chunks when the engine, settings, and effect allow it. Audio starts before synthesis ends.
- Splits long text into fragments. Later fragments wait until the current one nears its end (`commands/tts/jit.rs`).
- Plays queued readings in call order. A new reading either interrupts or waits (`playback.on_retrigger`).
- Pauses, resumes, stops, skips, and seeks. Scoped control requests act only on the audible reading.
- Applies speed, pitch, volume, and one effect. A speed other than 1.0, or a non-live effect, uses the batch path.
- Ducks other apps' audio on Windows and Linux while a reading plays.
- Keeps CopySpeech's webview audio on the desktop's current default output sink on Linux (`audio_route.rs`), even after Bluetooth speakers connect or the app restarts.
- Reports playback start and finish to Rust waiters, ducking, the browser companion, and the HUD.

## Components (C4 level 3)

Solid arrows show calls and events. The dashed arrow shows a path with no production feed.

```mermaid
flowchart TB
    subgraph rust ["Rust core (src-tauri/src)"]
        synth["Speak entry and orchestration<br/>commands/tts/synthesis.rs"]
        gate["Reading gate and JIT<br/>queued_gate.rs, jit.rs"]
        scope["Abort scope and control requests<br/>abort.rs, speak_requests.rs"]
        signal["Playback signals<br/>playback_signal.rs"]
        duck["Ducking (Windows/Linux)<br/>audio_duck.rs"]
        rqueue["Rust queue mirror<br/>fragment_queue.rs"]
        pcmd["Playback commands<br/>commands/playback.rs"]
        rodio["Rust rodio player<br/>audio/player.rs"]
    end
    subgraph web ["Webview (src/lib/stores)"]
        store["PlaybackStore<br/>playback-store.svelte.ts"]
        owner["Stream owner and held runs<br/>playback-store.svelte.ts"]
        bqueue["Batch queue<br/>playback/fragment-queue.ts"]
        pcm["PCM scheduler<br/>playback/pcm-stream.ts"]
        media["Audio element and AudioContext"]
    end
    engine["TTS engine<br/>see Engines feature"]
    device["Audio output device"]
    ffmpeg["ffmpeg on PATH<br/>file output only"]
    hud["HUD and captions"]
    control["Control server and browser bridge"]

    synth -->|"wait turn, JIT"| gate
    synth -->|"scope, generation"| scope
    synth -->|"synthesize"| engine
    synth -->|"fragments and PCM chunks"| store
    synth -->|"mirror fragments"| rqueue
    synth -->|"convert format"| ffmpeg
    gate -->|"caption progress"| signal
    control -->|"cancel, owner check"| scope
    scope -->|"owner-gated events"| pcmd
    pcmd -->|"stop, pause, resume, seek"| store
    control -->|"skip, seek to fragment"| store
    store -->|"chunks"| owner
    store -->|"fragments"| bqueue
    store -->|"PCM"| pcm
    bqueue -->|"element source"| media
    pcm -->|"scheduled sources"| device
    media -->|"sound"| device
    store -->|"playback started or finished"| signal
    store -->|"playback started or finished"| duck
    store -->|"HUD frames"| hud
    rodio -.->|"no feed in production"| device
```

| Component                          | Responsibility                                                    | Code                                                                    |
| ---------------------------------- | ----------------------------------------------------------------- | ----------------------------------------------------------------------- |
| Speak entry and orchestration      | Runs one reading: text preparation, cache lookup, synthesis, emit | `commands/tts/synthesis.rs:speak_now_internal`, `speak_queued_internal` |
| Reading gate                       | One reading emits at a time. A waiting reading flushes the holder | `commands/tts/queued_gate.rs:QueuedGate`                                |
| JIT gate                           | Decides when the next fragment is submitted                       | `commands/tts/jit.rs:JitWaiter`, `synthesis.rs:wait_for_jit_window`     |
| Abort scope                        | Abort generation and reading identity for each reading            | `abort.rs:AbortScope`, `do_abort_synthesis`                             |
| Control requests and speaker owner | Request phases, scoped stop, which reading is audible             | `speak_requests.rs:Registry`, `PlaybackOwner`                           |
| Playback signals                   | Finish waiters, caption snapshot, playback progress               | `playback_signal.rs:listen`, `current_progress`                         |
| Ducking                            | Lowers other apps' audio on Windows and Linux and restores it     | `audio_duck.rs:listen`, `restore_all`                                   |
| Default-sink routing (Linux)       | Moves CopySpeech's own stream back onto the default sink          | `audio_route.rs:start`, `reconcile`                                     |
| Rust queue mirror                  | Fragment list for queue commands. Status does not track playback  | `fragment_queue.rs:FragmentQueue`                                       |
| Playback commands                  | Emit stop, pause, resume, and seek events                         | `commands/playback.rs`                                                  |
| Rust rodio player                  | Player thread. No production path sends it audio                  | `audio/player.rs:AudioPlayer`                                           |
| PlaybackStore                      | Audible state, fragment and chunk feeds, listeners                | `playback-store.svelte.ts:PlaybackStore`                                |
| Stream owner                       | Active PCM scheduler and waiting streamed readings                | `playback-store.svelte.ts:StreamOwner`                                  |
| Batch queue                        | Plays complete fragments in order. Replay and rewind              | `playback/fragment-queue.ts:FragmentQueue`                              |
| PCM scheduler                      | Schedules PCM chunks, stretches speed and pitch, skips            | `playback/pcm-stream.ts:PcmStreamScheduler`                             |
| Effects                            | Batch effect render and the live walkie-talkie chain              | `playback/effects/**`, `effects-gate.ts:effectiveEffect`                |

## Depends on and used by

- Uses:
  - [Engines](../engines/README.md): synthesis backends, streaming support, runtime readiness.
  - [Text preparation](../text-preparation/README.md): sanitizing, pagination, post-processing.
  - [Captions and HUD](../captions-hud/README.md): caption timings and HUD frames.
  - [History and cache](../history-cache/README.md): saved audio, replays, the speech cache.
  - [Settings and profiles](../settings-profiles/README.md) and [config](../../operations/config.md): speed, pitch, volume, effects, retrigger, ducking.
- Used by:
  - [Trigger](../trigger/README.md): hotkey, tray, and double-copy speaks.
  - [Browser companion](../browser-companion/README.md): follows playback and sends page controls.
  - [External control](../external-control/README.md): `/speak`, `/stop`, `/pause`, `/resume`, `/seek`.

## External dependencies

| Dependency               | Used for                                                                                                      | Code                                                                                                |
| ------------------------ | ------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------- |
| Audio output             | The webview plays through `AudioContext` and an `<audio>` element                                             | `playback-store.svelte.ts:setAudioElement`, `pcm-stream.ts:PcmStreamScheduler`                      |
| Windows audio sessions   | Lowers and restores other apps' session volume through WASAPI                                                 | `audio_duck.rs` (Windows module, `windows` crate)                                                   |
| PipeWire/Pulse (`pactl`) | Lowers and restores other apps' sink-input volume on Linux; moves CopySpeech's own stream to the default sink | `pulse.rs`, `audio_duck.rs` (Linux module), `audio_route.rs`                                        |
| ffmpeg on PATH           | Converts saved WAV to MP3, OGG, or FLAC. Only file output calls it                                            | `audio/format.rs:convert_audio_format`, `check_ffmpeg_available`, `synthesis.rs:handle_file_output` |
| rodio                    | Rust output crate for the player thread                                                                       | `audio/player.rs:AudioPlayer`, `src-tauri/Cargo.toml`                                               |

## Lifecycle

Playback has no single state enum. Four parts hold it:

- Control request phase, in Rust (`speak_requests.rs:Phase`).
- Queue status, in Rust (`fragment_queue.rs:QueueStatus`). It does not follow playback.
- Speaker owner, in Rust (`speak_requests.rs:PlaybackOwner`).
- Booleans and queues, in the webview: `isPlaying`, `isPaused`, `isSynthesizing`, `isLoadingAudio`.

[States](states.md) shows each part and the mismatches between them. [Flows](flows.md) shows the sequences.

## Open questions

- Latency targets for first audio and gaps between fragments are TBD. See [NFR](../../architecture/nfr.md). (owner: TBD)
- Keep or remove the Rust rodio player? No production path sends it audio. (owner: TBD)
- Retrigger default: the config default is `interrupt`. A comment in `speak_queued_internal` says queue. Which one is intended? (owner: TBD)
- Scoped controls wait up to 2 s for ownership (`CONTROL_OWNER_WAIT`). Is that bound intended? (owner: TBD)
- Ducking restores after 10 minutes with no finish event (`MAX_DUCK`). Is that bound intended? (owner: TBD)

## See also

[Data](data.md) · [States](states.md) · [Flows](flows.md) · [Glossary](../../glossary.md) · [Containers](../../architecture/c4-containers.md)
