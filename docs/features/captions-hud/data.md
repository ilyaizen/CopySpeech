---
title: Captions and HUD – data
owner: TBD
sources:
  - src-tauri/src/config/hud.rs
  - src-tauri/src/config/mod.rs
  - src-tauri/src/config/playback.rs
  - src-tauri/src/tts/captions.rs
  - src-tauri/src/hud.rs
  - src-tauri/src/playback_signal.rs
  - src-tauri/src/commands/tts/synthesis.rs
  - src/lib/types/hud.ts
  - src/lib/types.ts
  - src/lib/models/captions.ts
  - src/lib/stores/hud-store.svelte.ts
  - src/lib/stores/playback-store.svelte.ts
verified: deb7653
status: current
---

# Captions and HUD – data

This page lists the settings, payloads, files, and memory state of the feature. Where the global config file lives is in [config](../../operations/config.md). Profile data belongs to [Settings and profiles](../settings-profiles/README.md).

## Entities

```mermaid
erDiagram
    HUD_CONFIG {
        bool enabled
        string position
        int width
        int height
        float opacity
    }
    CAPTION_ALIGNMENT ||--o{ WORD_TIMING : words
    CAPTION_ALIGNMENT {
        string text
    }
    WORD_TIMING {
        int text_start
        int text_end
        float start_ms
        float end_ms
    }
    CAPTION_FRAME }o--o| CAPTION_ALIGNMENT : captions
    CAPTION_FRAME {
        string text
        float position_ms
        float duration_ms
        bool paused
        bool active
        int fragment_index
        float reading_progress
    }
    CAPTION_SIDECAR ||--|| CAPTION_ALIGNMENT : stores
    CAPTION_SNAPSHOT ||--|| CAPTION_FRAME : last
```

`HUD_CONFIG` lives in the global config file. `CAPTION_ALIGNMENT` travels in events and sits in sidecar files. `CAPTION_FRAME` and `CAPTION_SNAPSHOT` exist in memory only.

## Settings

Source: `src-tauri/src/config/hud.rs` `HudConfig`, `src-tauri/src/config/mod.rs` `AppConfig::default`, `src-tauri/src/config/playback.rs`.

| Field                        | Type   | Meaning                                                        | Valid values                                                                                                | Default                            | Written by                                                   |
| ---------------------------- | ------ | -------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- | ---------------------------------- | ------------------------------------------------------------ |
| `hud.enabled`                | bool   | HUD switch. The HUD also needs `general.experimental_enabled`. | true, false                                                                                                 | false                              | Advanced settings (`advanced-settings.svelte`), `set_config` |
| `hud.position`               | string | Screen preset for the HUD.                                     | `top-left`, `top-center`, `top-right`, `bottom-left`, `bottom-center`, `bottom-right` (`HudPresetPosition`) | `bottom-left`                      | Advanced settings                                            |
| `hud.width`                  | int    | Width used for position math. Not a window size.               | At least 50 (`HudConfig::validate`)                                                                         | 300                                | `set_config`. No UI control                                  |
| `hud.height`                 | int    | Height used for position math. Not a window size.              | At least 20                                                                                                 | 100                                | `set_config`. No UI control                                  |
| `hud.opacity`                | float  | Validated. No Rust code reads it.                              | 0.0 to 1.0                                                                                                  | 0.85                               | `set_config`. No UI control                                  |
| `playback.caption_animation` | bool   | Animates the highlight pill.                                   | true, false                                                                                                 | true (`default_caption_animation`) | Appearance settings (`appearance-settings.svelte`)           |

The settings select in Advanced settings shows one list: `disabled` plus the six presets. Choosing `disabled` sets `hud.enabled` to false (`advanced-settings.svelte`).

The native window size comes from `src-tauri/tauri.conf.json`, not from `hud.width` and `hud.height`: 300 by 140, no frame, transparent, always on top, hidden at start.

## Caption alignment

Source: `src-tauri/src/tts/captions.rs`. The TypeScript copy is in `src/lib/models/captions.ts`.

| Field                | Type   | Meaning                        | Valid values                                                  | Units             | Written by                   |
| -------------------- | ------ | ------------------------------ | ------------------------------------------------------------- | ----------------- | ---------------------------- |
| `text`               | string | The text the timings refer to. | Any text                                                      | –                 | Engine, `estimate_alignment` |
| `words[].text_start` | int    | Word start in `text`.          | At or after the previous `text_end`. On a code point boundary | UTF-16 code units | Engine, `estimate_alignment` |
| `words[].text_end`   | int    | Word end in `text`.            | After `text_start`, at most the length of `text`              | UTF-16 code units | Same                         |
| `words[].start_ms`   | float  | Word start in the audio.       | Finite. At or after the previous `end_ms`                     | milliseconds      | Same                         |
| `words[].end_ms`     | float  | Word end in the audio.         | Finite. At or after `start_ms`                                | milliseconds      | Same                         |

Rust checks these rules in `CaptionAlignment::validate`. The webview checks the same rules in `validCaptionAlignment`. Both drop captions that fail. The audio plays without highlight.

Timings belong to one audio clip and use that clip's clock (module header of `captions.rs`). `concat_speech` joins clips by sample count. It drops words that start after the decoded audio and clamps word ends. The alignment carries no native or estimated flag.

Estimation (`estimate_alignment`): strip `[...]` emote tags, split the text into alphanumeric runs (`text_map::tokenize`), and share the measured duration by token length. Empty text or a duration of 0 or less gives no words.

## Caption frame (`hud:caption`)

Source: `src/lib/types/hud.ts` `HudCaptionPayload`, `src/lib/stores/playback-store.svelte.ts` `publishCaption`. The playback store builds one frame every 25 ms while a reading plays.

| Field              | Type                | Meaning                                                                      | Valid values              | Units        |
| ------------------ | ------------------- | ---------------------------------------------------------------------------- | ------------------------- | ------------ |
| `text`             | string              | Text of the audible fragment.                                                | Any text                  | –            |
| `captions`         | alignment, optional | Timings for `text`.                                                          | Valid alignment or absent | See above    |
| `position_ms`      | float               | Playhead inside this fragment.                                               | 0 or more                 | milliseconds |
| `duration_ms`      | float               | Length of this fragment.                                                     | 0 or more                 | milliseconds |
| `paused`           | bool                | Reading is paused.                                                           | true, false               | –            |
| `active`           | bool                | Audio is audible now. False while buffering, seeking, or ended.              | true, false               | –            |
| `fragment_index`   | int, optional       | Zero-based fragment under the playhead.                                      | 0 or more                 | –            |
| `reading_progress` | float, optional     | Progress through the whole reading. Absent until a fragment length is known. | 0 to 1                    | fraction     |

The same frame goes to three places: the HUD (`emitTo("hud", "hud:caption")`, only when the HUD is on), the Play page, and Rust (`report_playback_caption`, at most every 100 ms).

## HUD events

| Event                                                                            | Sender                                | Payload                                                                                                                                                | Code                                                         |
| -------------------------------------------------------------------------------- | ------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------ |
| `hud:start`                                                                      | Rust, 50 ms after the window shows    | `envelope` (amplitude values and duration), `text`, `provider`, `voice`                                                                                | `hud.rs` `show_hud`, `HudStartPayload`                       |
| `hud:synthesizing`                                                               | Rust, 50 ms after the window shows    | `text`, `provider`, `voice`, `duration_ms`                                                                                                             | `hud.rs` `show_hud_synthesizing`                             |
| `hud:playback_start`                                                             | Rust, 50 ms after the window shows    | `text`, `provider`, `voice`, `audio_duration_ms`                                                                                                       | `hud.rs` `show_hud_playback`                                 |
| `hud:synthesis-progress`                                                         | Rust                                  | `estimated_total_ms`, `elapsed_ms`, `fragment_index`, `fragment_total`, `is_paginated`, `confidence`, `text_preview`, `total_chars`, `processed_chars` | `hud.rs` `emit_synthesis_progress`                           |
| `hud:clipboard-copied`                                                           | Rust, at once                         | `trigger_window_ms`                                                                                                                                    | `hud.rs` `show_hud_clipboard_copied`                         |
| `hud:stop`                                                                       | Rust `hide_hud` or the playback store | none                                                                                                                                                   | `hud.rs` `hide_hud`, `playback-store.svelte.ts` `handleStop` |
| `hud:caption`                                                                    | Playback store                        | Caption frame                                                                                                                                          | `playback-store.svelte.ts` `publishCaption`                  |
| `hud:amplitude`                                                                  | Analyser                              | `bars` (list of numbers)                                                                                                                               | `src/lib/stores/playback/analyser.ts`                        |
| `pagination:started`, `pagination:fragment-started`, `pagination:fragment-ready` | Rust                                  | `current_index`, `total`, `is_paginated`                                                                                                               | `use-hud-events.ts`                                          |

Every `show_*` function returns early when `is_hud_effective` is false. `emit_synthesis_progress` does the same.

## Caption sidecar file

Source: `src-tauri/src/tts/captions.rs` `write_sidecar`, `read_sidecar`, `remove_sidecar`.

- Path: the audio path plus `.captions.json`.
- Content: one `CaptionAlignment` as JSON. It holds the spoken text.
- Write: `write_sidecar` refuses an invalid alignment. A failed write logs a warning and the reading continues.
- Read: `read_sidecar` logs and ignores a file that does not parse or does not validate.
- Writers: history audio (`synthesis.rs:845`), speech cache entries (`synthesis.rs:900`), and saved file output (`synthesis.rs:2128`).
- Cleaners: history delete (`commands/history.rs` at lines 278 and 586; `clear_history` removes no sidecar), cache eviction (`synthesis.rs:944`), and the CLI runner after it reads a one-shot result (`tts/cli.rs`).

The sidecar sits beside every audio file the app keeps. Retention follows the audio file. See [History and cache](../history-cache/README.md).

## Memory only

| State               | Where                                                                                       | Lifetime                                                            |
| ------------------- | ------------------------------------------------------------------------------------------- | ------------------------------------------------------------------- |
| Caption snapshot    | `RECENT_CAPTION` in `src-tauri/src/playback_signal.rs`                                      | Per process. Fresh for 4 s after its last report (`CAPTION_FRESH`). |
| HUD content state   | `hud-store.svelte.ts` fields such as `caption`, `isVisible`, `isSynthesizing`, `audibleRun` | Per HUD webview. Cleared by `handleStop`.                           |
| Caption clock state | `_captionTimer`, `_lastCaption`, `_streamCaptions` in `playback-store.svelte.ts`            | Per reading. Cleared by `stopCaptionClock`.                         |

## Known mismatches

- `hud.opacity` has a validator and a default, and no Rust code reads it. A search of `src-tauri/src` finds only `config/hud.rs`.
- `hud.width` and `hud.height` size no window. The window is 300 by 140 in `tauri.conf.json`, and the default height is 100. `compute_hud_position` treats the values as physical pixels (`hud.rs`).
- The Play page mock config (`src/lib/components/play-page.svelte:126`) and the test fixture (`src/lib/test-fixtures/app-config.ts:39`) use `bottom-right`. The Rust default is `bottom-left`.
- The TypeScript `HudConfig` has an optional `theme` field (`src/lib/types.ts:288`). The Rust `HudConfig` has no such field.
- Rust builds `envelope` in `hud:start`. The TypeScript `HudStartPayload` has no `envelope` field, so the webview ignores it.
- The [glossary](../../glossary.md) says captions are native or estimated. `CaptionAlignment` stores no such flag, so no UI can show it.
- A comment in `playback-store.svelte.ts` (`stopCaptionClock`) says the status route stays fresh for "one second". The code uses 4 s (`playback_signal.rs` `CAPTION_FRESH`).

## Open questions

- Keep or remove `hud.opacity`, `hud.width`, and `hud.height`? (owner: product)
- Does the sidecar need an expiry apart from its audio file? (owner: product)
- Does the cache need sidecars when history is off? The code writes them for cache entries too. (owner: product)

## See also

[Overview](README.md) · [States](states.md) · [Flows](flows.md) · [Config](../../operations/config.md) · [Glossary](../../glossary.md)
