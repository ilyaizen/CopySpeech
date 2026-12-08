---
title: Captions and HUD – flows
owner: TBD
sources:
  - src-tauri/src/hud.rs
  - src-tauri/src/tts/captions.rs
  - src-tauri/src/tts/stream.rs
  - src-tauri/src/playback_signal.rs
  - src-tauri/src/control_server.rs
  - src-tauri/src/commands/tts/synthesis.rs
  - src/lib/stores/playback-store.svelte.ts
  - src/lib/stores/hud-store.svelte.ts
  - src/lib/models/captions.ts
verified: deb7653
status: current
---

# Captions and HUD – flows

Four flows cover the critical paths: first caption, stop, failure before audio, and status polling. Engine request details are in [Engines flows](../engines/flows.md). Queue and transport details are in [Playback flows](../playback/flows.md).

## First caption of a reading

The HUD shows "Processing..." while the engine works. It shows words only after audio is audible.

```mermaid
sequenceDiagram
    autonumber
    participant Synth as synthesis.rs
    participant Hud as hud.rs
    participant HudWv as HUD webview
    participant Eng as Engine and stream
    participant Store as Playback store
    participant Rust as playback_signal.rs
    Synth->>Hud: show_hud_synthesizing with text
    Hud->>Hud: guard is_hud_effective, show and position window
    Hud-->>HudWv: hud:synthesizing after 50 ms
    HudWv->>HudWv: Hidden to Synthesizing
    Synth->>Eng: synthesize
    Eng-->>Synth: audio and optional CaptionAlignment
    Synth->>Synth: validate, keep audio if captions are invalid
    Synth-->>Store: audio-fragment-ready with captions
    Synth->>Hud: show_hud at the first fragment
    Hud-->>HudWv: hud:start after 50 ms, ignored when latched
    Store->>Store: validCaptionAlignment, else captions null
    Store->>Store: audio element plays, start caption clock
    loop every 25 ms
        Store->>Store: publishCaption builds a frame
        Store-->>HudWv: hud:caption with frame, when HUD is on
        HudWv->>HudWv: latch audibleRun, Synthesizing to Playing
        HudWv->>HudWv: buildCaptions, find active word, glide pill
        Store-->>Rust: report_playback_caption, at most every 100 ms
    end
```

| Step           | Code                                                                                                                                           |
| -------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| HUD show       | `src-tauri/src/hud.rs` `show_hud_synthesizing`, `show_hud`. `shows_hud_for_emit` lets a split reading show the HUD at fragment 0 only          |
| Caption source | Engine alignment, or `estimate_alignment` for Fish Audio. See [overview](README.md#where-captions-come-from)                                   |
| Validation     | `captions.rs` `CaptionAlignment::validate`, called by `stream.rs` `collect_speech` and the batch path. Invalid captions log a warning and drop |
| Carry          | `synthesis.rs` `emit_audio_fragment` (batch) and `emit_audio_stream_chunk` (stream) attach `captions`                                          |
| Clock          | `playback-store.svelte.ts` `startCaptionClock`, `publishCaption`                                                                               |
| Draw           | `hud-store.svelte.ts` `handleCaption`, `hud-playback-content.svelte`, `models/captions.ts` `buildCaptions`, `activeCaptionWord`                |

Three cases give text without a moving highlight:

- The engine sends no captions. `publishCaption` sends a frame with `captions` absent.
- The alignment fails validation in Rust or in `validCaptionAlignment`. The audio plays untouched.
- The alignment `text` differs from the displayed text. `buildCaptions` then uses no timings, so no word lights up.

A streamed reading keys captions by `fragment_index`, and the clock starts at the first accepted chunk. A `ChunkItem::ClearCaptions` item resets the captions gathered so far (`stream.rs` `collect_speech`).

## Stop mid-reading

```mermaid
sequenceDiagram
    autonumber
    actor User
    participant Page as Play page
    participant Store as Playback store
    participant HudWv as HUD webview
    participant Abort as abort.rs
    participant Hud as hud.rs
    User->>Page: press Stop
    Page->>Store: handleStop
    Store->>Store: stop clock, clear frames
    Store-->>HudWv: hud:stop
    HudWv->>HudWv: handleStop, clear latch, Hidden
    Store-->>Abort: report_playback_caption active false
    Page->>Abort: abort_synthesis
    Abort-->>Store: synthesis-aborted and playback-stop
    Store->>Store: handleStop again
    alt Linux
        Hud->>Hud: hud:stop listener hides the window
    else Windows or macOS
        Hud->>Hud: window stays where it was, content is transparent
    end
```

| Step        | Code                                                                 |
| ----------- | -------------------------------------------------------------------- |
| Store stop  | `playback-store.svelte.ts` `handleStop`, `stopCaptionClock`          |
| HUD content | `hud-store.svelte.ts` `handleStop`                                   |
| Linux hide  | `hud.rs` `listen_for_stop`                                           |
| Abort path  | `src-tauri/src/abort.rs`. See [Playback flows](../playback/flows.md) |

`handleStop` can run several times for one press. See [Playback flows](../playback/flows.md#stop-or-abort-mid-synthesis). Each run is safe to repeat. The HUD store resets its fields.

## Failure before the first audio

> Inferred: the HUD can stay in "Processing..." after a reading fails before any audio plays. This page did not reproduce it.

```mermaid
sequenceDiagram
    autonumber
    participant Synth as synthesis.rs
    participant Hud as hud.rs
    participant HudWv as HUD webview
    participant Store as Playback store
    Synth->>Hud: show_hud_synthesizing
    Hud-->>HudWv: hud:synthesizing
    HudWv->>HudWv: Synthesizing
    Synth->>Synth: section fails after retries
    Synth-->>Store: reading-failed
    Store->>Store: set error, markTerminal, footer error
    Note over HudWv: No hud:stop on this path, so the state can stay
```

| Step          | Code                                                                                                                                                         |
| ------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Failure event | `synthesis.rs` `report_section_failure`                                                                                                                      |
| Store handler | `playback-store.svelte.ts` `reading-failed` listener. It sets the error and calls `markTerminal`. It does not emit `hud:stop`                                |
| HUD state     | `hud-store.svelte.ts` `handleSynthesizing` sets Synthesizing. `handleStart`, `handlePlaybackStart`, `handleStop`, and `handleCaption` (when active) clear it |

The next reading, or any Stop, resets the HUD. A later `hud:caption` frame also clears Synthesizing (H4 in [states](states.md)).

## Status polling

An external client reads the last caption through the control server. The route is read-only.

```mermaid
sequenceDiagram
    autonumber
    participant Client as Status client
    participant Ctl as control_server.rs
    participant Sig as playback_signal.rs
    participant Store as Playback store
    loop while a reading plays
        Store->>Sig: report_playback_caption, at most every 100 ms
    end
    Client->>Ctl: GET /status
    Ctl->>Sig: current_caption
    alt last report younger than 4 s
        Sig-->>Ctl: caption JSON as sent
        Ctl-->>Client: the JSON
    else stale or empty
        Sig-->>Ctl: none
        Ctl-->>Client: {"active":false}
    end
    Store->>Sig: report active false on stop
```

| Step      | Code                                                                                           |
| --------- | ---------------------------------------------------------------------------------------------- |
| Report    | `playback_signal.rs` `report_playback_caption`, `remember_caption`                             |
| Read      | `playback_signal.rs` `current_caption`; `control_server.rs` `status_body`                      |
| Freshness | `CAPTION_FRESH` (4 s). A comment explains that a hidden webview throttles timers to about 1 Hz |

The route serves the stored JSON as it arrived. It does not validate it (`report_playback_caption` takes a JSON value and stores its text). Other control routes are in [External control](../external-control/README.md).

## Clipboard toast

A single clipboard copy shows a short toast. `clipboard/mod.rs` calls `hud::show_hud_clipboard_copied` with the double-copy window. The function shows and positions the window, then emits `hud:clipboard-copied` at once. The HUD store shows the toast only when no reading is visible or synthesizing (H8). See [Trigger flows](../trigger/flows.md).

## Open questions

- Does the HUD need a stop event when a reading fails? (owner: engineering)
- Does the status route need to validate what the webview reports? (owner: engineering)

## See also

[Overview](README.md) · [Data](data.md) · [States](states.md) · [Playback flows](../playback/flows.md) · [Glossary](../../glossary.md)
