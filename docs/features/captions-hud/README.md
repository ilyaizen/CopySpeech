---
title: Captions and HUD – overview
owner: TBD
sources:
  - src-tauri/src/hud.rs
  - src-tauri/src/hud_layershell.rs
  - src-tauri/src/config/hud.rs
  - src-tauri/src/tts/captions.rs
  - src-tauri/src/tts/stream.rs
  - src-tauri/src/playback_signal.rs
  - src-tauri/capabilities/hud.json
  - src-tauri/tauri.conf.json
  - src/routes/hud/**
  - src/lib/components/hud/**
  - src/lib/components/hud-overlay.svelte
  - src/lib/composables/use-hud-events.ts
  - src/lib/stores/hud-store.svelte.ts
  - src/lib/models/captions.ts
  - src/lib/utils/caption-glide.ts
  - src/lib/types/hud.ts
verified: deb7653
status: current
---

# Captions and HUD

This feature shows what the engine is saying. A caption is the spoken text with one timing per word. The HUD is a small overlay window that shows the waveform or the captions while a reading plays.

## What it does

- Carries word timings from the engine to the screen – `src-tauri/src/tts/captions.rs` `CaptionAlignment`.
- Highlights the spoken word on the Play page and in the HUD – `src/lib/models/captions.ts` `buildCaptions`, `activeCaptionWord`.
- Shows the HUD overlay while a reading synthesizes and plays – `src-tauri/src/hud.rs` `show_hud_synthesizing`, `show_hud`.
- Shows a short toast after a single clipboard copy – `hud.rs` `show_hud_clipboard_copied`.
- Reports the last caption frame to Rust for `GET /status` – `src-tauri/src/playback_signal.rs` `report_playback_caption`, `current_caption`.
- Saves timings next to saved audio – `captions.rs` `write_sidecar`, `read_sidecar`, `remove_sidecar`.

The HUD runs only when `general.experimental_enabled` and `hud.enabled` are both true (`AppConfig::is_hud_effective`). Terms follow the [glossary](../../glossary.md).

## Components (C4 level 3)

```mermaid
flowchart TB
    engines["Engines<br/>xai, cartesia, elevenlabs_timing, fish, local_daemon"]
    subgraph core["Rust core"]
        cap["Caption model and sidecars<br/>tts/captions.rs"]
        carrier["Chunk carriers<br/>tts/stream.rs"]
        synth["Synthesis and emit<br/>commands/tts/synthesis.rs"]
        hudrs["HUD window control<br/>hud.rs, hud_layershell.rs"]
        hudcfg["HUD config<br/>config/hud.rs"]
        sig["Caption snapshot<br/>playback_signal.rs"]
        ctl["Control server GET /status<br/>control_server.rs"]
    end
    subgraph mainwv["Main webview"]
        pstore["Playback store<br/>caption clock, publishCaption"]
        analyser["Analyser<br/>stores/playback/analyser.ts"]
        playpage["Play page captions<br/>play-page.svelte"]
        model["Caption model<br/>models/captions.ts, caption-glide.ts"]
    end
    subgraph hudwv["HUD webview at /hud"]
        events["Event listeners<br/>use-hud-events.ts"]
        hstore["HUD store<br/>hud-store.svelte.ts"]
        overlay["Overlay<br/>hud-overlay.svelte, hud/*.svelte"]
    end
    client(["Status client"])

    engines -->|"alignment"| carrier
    carrier -->|"validated captions"| synth
    synth -->|"uses"| cap
    synth -->|"audio-fragment-ready and audio-stream-chunk with captions"| pstore
    synth -->|"show_hud calls"| hudrs
    hudrs -->|"reads"| hudcfg
    hudrs -->|"hud events and window moves"| events
    pstore -->|"hud:caption every 25 ms"| events
    analyser -->|"hud:amplitude"| events
    pstore -->|"report_playback_caption"| sig
    ctl -->|"reads"| sig
    client -->|"HTTP"| ctl
    pstore --> playpage
    playpage --> model
    events --> hstore --> overlay
    overlay --> model
```

| Component               | Responsibility                                                               | Code                                                                                                  |
| ----------------------- | ---------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| Caption model           | Word timings, validation, estimation, concatenation, sidecar files           | `src-tauri/src/tts/captions.rs` `CaptionAlignment`, `validate`, `estimate_alignment`, `concat_speech` |
| Chunk carriers          | Pass captions beside PCM. Drop invalid captions and keep the audio           | `src-tauri/src/tts/stream.rs` `ChunkItem::Captions`, `collect_speech`                                 |
| Synthesis and emit      | Attach captions to audio events. Call the HUD show functions. Write sidecars | `src-tauri/src/commands/tts/synthesis.rs`                                                             |
| HUD window control      | Park, show, position, and hide the native window. Emit `hud:*` events        | `src-tauri/src/hud.rs`                                                                                |
| Layer-shell anchors     | Place the HUD on Wayland by anchors                                          | `src-tauri/src/hud_layershell.rs` `apply_anchors` (Linux only)                                        |
| HUD config              | Enabled flag, position preset, size, opacity, validation                     | `src-tauri/src/config/hud.rs` `HudConfig`                                                             |
| Caption snapshot        | Last caption JSON from the webview, fresh for 4 s                            | `src-tauri/src/playback_signal.rs` `CaptionSnapshot`                                                  |
| Playback store          | Caption clock, caption frames, `hud:caption` emit                            | `src/lib/stores/playback-store.svelte.ts` `publishCaption`                                            |
| Analyser                | Waveform bars for the HUD                                                    | `src/lib/stores/playback/analyser.ts`                                                                 |
| Caption model (TS)      | Build words and phrases from timings. Find the active word                   | `src/lib/models/captions.ts`                                                                          |
| Caption glide           | Animated highlight pill                                                      | `src/lib/utils/caption-glide.ts`                                                                      |
| HUD listeners and store | Receive `hud:*` events and keep HUD state                                    | `src/lib/composables/use-hud-events.ts`, `src/lib/stores/hud-store.svelte.ts`                         |
| Overlay                 | Draw the waveform, captions, progress, and toast                             | `src/lib/components/hud-overlay.svelte`, `src/lib/components/hud/`                                    |
| HUD window definition   | Size, transparency, always on top, hidden at start                           | `src-tauri/tauri.conf.json` window `hud`                                                              |
| HUD permissions         | Events and window calls the HUD webview can make                             | `src-tauri/capabilities/hud.json`                                                                     |

## Where captions come from

| Source                     | Timings                                                                                                                | Code                                                                                         |
| -------------------------- | ---------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------- |
| xAI, Cartesia, ElevenLabs  | Native timestamps from the provider                                                                                    | `src-tauri/src/tts/xai.rs` `captions_from_timestamps`, `cartesia.rs`, `elevenlabs_timing.rs` |
| Fish Audio                 | Estimated from the decoded audio length                                                                                | `src-tauri/src/tts/fish.rs` `captions_for_audio`                                             |
| Local engines and Edge-TTS | Read from `<audio>.captions.json` next to the wrapper output. The local daemon streams captions as chunk items instead | `src-tauri/src/tts/cli.rs`, `edge.rs`, `local_daemon.rs` (lines 122–139)                     |
| Other engines              | None. The overlay shows the text without highlight                                                                     | `src/lib/stores/playback-store.svelte.ts` `publishCaption`                                   |

> Inferred: the last row follows from the code above. No other backend builds a `CaptionAlignment`. The engine matrix in [engines](../engines/README.md) lists engine capabilities.

## External dependencies

| Dependency                         | Used for                                             | Code                                                      |
| ---------------------------------- | ---------------------------------------------------- | --------------------------------------------------------- |
| Tauri 2 events and windows         | `hud:*` events, window show, move, and click-through | `src-tauri/src/hud.rs`                                    |
| `gtk` and `gtk-layer-shell` crates | Wayland anchors for the HUD                          | `src-tauri/src/hud_layershell.rs`, `src-tauri/Cargo.toml` |
| `rodio` decoder                    | Measure audio length when joining fragments          | `src-tauri/src/tts/captions.rs` `concat_speech`           |
| `Intl.Segmenter`                   | Split text into words in the webview                 | `src/lib/models/captions.ts` `buildCaptions`              |
| Web Audio `AnalyserNode`           | Waveform bars                                        | `src/lib/stores/playback/analyser.ts`                     |

## Depends on and used by

- Gets caption data from [Engines](../engines/README.md).
- Gets the audible clock and reading events from [Playback](../playback/README.md).
- Gets prepared text from [Text preparation](../text-preparation/README.md).
- Shows the clipboard toast for [Trigger](../trigger/README.md).
- Reads caption sidecars when it replays saved audio. See [History and cache](../history-cache/README.md).
- Gets its settings from [Settings and profiles](../settings-profiles/README.md).
- Feeds caption timing to the [Browser companion](../browser-companion/README.md) and the status route of [External control](../external-control/README.md).

> Inferred: the sibling links describe roles from the code paths. Each sibling README confirms or corrects its role.

## Open questions

- Does the user need to see whether captions are native or estimated? `CaptionAlignment` has no flag for it. (owner: product)
- Does the HUD need an opacity setting? `hud.opacity` is validated and has no Rust reader. See [data](data.md). (owner: product)
- Does a failed reading need to hide the HUD? See [flows](flows.md). (owner: engineering)
- Does the HUD need to hide the native window on Windows and macOS after a webview stop? See [states](states.md). (owner: engineering)

## See also

[Data](data.md) · [States](states.md) · [Flows](flows.md) · [Playback](../playback/README.md) · [Engines](../engines/README.md) · [Glossary](../../glossary.md)
