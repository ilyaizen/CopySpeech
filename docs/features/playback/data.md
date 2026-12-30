---
title: Playback – data
owner: TBD
sources:
  - src-tauri/src/config/playback.rs
  - src-tauri/src/config/tts.rs
  - src-tauri/src/config/effects.rs
  - src-tauri/src/config/general.rs
  - src-tauri/src/config/mod.rs
  - src-tauri/src/audio_duck.rs
  - src-tauri/src/paths.rs
  - src-tauri/src/speak_requests.rs
  - src-tauri/src/playback_signal.rs
  - src-tauri/src/commands/tts/synthesis.rs
  - src/lib/stores/playback-store.svelte.ts
  - src/lib/stores/playback/**
  - src/lib/effects-gate.ts
verified: deb7653
status: current
---

# Playback data

Playback owns five stored settings and one state file. Two more settings change how playback starts: retrigger mode and streaming. Runtime state lives in memory only. Other settings, such as the HUD and captions, are in their own features.

## Entities

```mermaid
erDiagram
    PLAYBACK_CONFIG ||--|| DUCK_CONFIG : "contains"
    VOICE_PROFILE ||--|| PROFILE_EFFECTS : "contains"
    DUCK_STATE_ENTRY }o--|| DUCK_CONFIG : "restored under"
    PLAYBACK_CONFIG {
        string on_retrigger
        int volume
        bool streaming_enabled
    }
    DUCK_CONFIG {
        bool enabled
        int level_percent
    }
    VOICE_PROFILE {
        float speed
        float pitch
    }
    PROFILE_EFFECTS {
        bool enabled
        string active_effect
    }
    DUCK_STATE_ENTRY {
        string id
        float original
        float applied
    }
```

## Data dictionary

| Entity.field                         | Type | Meaning                                                                         | Valid values                                                                      | Units                   | Default                                                                                             | Written by                                                                       | Read by                                                                                                                                             |
| ------------------------------------ | ---- | ------------------------------------------------------------------------------- | --------------------------------------------------------------------------------- | ----------------------- | --------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| VoiceProfile.speed                   | f32  | Playback rate. The stream path stretches it. The batch path sets `playbackRate` | 0.5 to 2.0 (`config/tts.rs:SPEED_RANGE`)                                          | factor, 1.0 is normal   | 1.0 (`VoiceProfile::default`)                                                                       | `set_config` (`commands/config.rs`). `set_playback_speed` has no frontend caller | `playback-store.svelte.ts:syncPlaybackConfig`, `playAudio`, `PcmStreamScheduler.setRate`. Rust `active_playback_speed`, `allows_streaming_playback` |
| VoiceProfile.pitch                   | f32  | Pitch ratio. The webview renders it into the batch buffer or the PCM stretch    | 0.75 to 1.35 (`config/tts.rs:PITCH_RANGE`)                                        | ratio, 1.0 is unchanged | 1.0                                                                                                 | `set_config`                                                                     | `playback-store.svelte.ts:buildPlaybackUrl`, `PcmStreamScheduler.setRate`                                                                           |
| VoiceProfile.effects.enabled         | bool | Profile effect on or off                                                        | true, false                                                                       | none                    | false (`ProfileEffects::default`)                                                                   | `set_config`, Effects page (`effects-page.svelte`)                               | `effectiveEffect` (`src/lib/effects-gate.ts`), Rust `effects_active` (`synthesis.rs`)                                                               |
| VoiceProfile.effects.active_effect   | enum | The effect. Stored in snake case                                                | none, walkie_talkie, game_boy, cyberpunk, holocall (`config/effects.rs:EffectId`) | none                    | none                                                                                                | `set_config`, Effects page                                                       | `effectiveEffect`. Only walkie_talkie streams live (`live.ts:createLiveEffect`)                                                                     |
| general.experimental_enabled         | bool | Master switch. Off forces effects off                                           | true, false                                                                       | none                    | true for new configs (`AppConfig::default`). false when the key is missing (`#[serde(default)]`)    | Advanced settings                                                                | `effects_active`, `effectiveEffect`                                                                                                                 |
| general.effects_enabled              | bool | Effects switch inside Experimental                                              | true, false                                                                       | none                    | true for new configs (`AppConfig::default`). false when the key is missing (`config/general.rs:66`) | Advanced settings                                                                | `effects_active`, `effectiveEffect`                                                                                                                 |
| PlaybackConfig.volume                | u8   | Output level. The webview sets `el.volume` to `volume / 100`                    | Any u8 (0 to 255). Save does not check the range (`config/mod.rs` `save_to`)      | percent                 | 100 (`default_volume`)                                                                              | `set_config`. `set_volume` has no frontend caller                                | `playback-store.svelte.ts:syncPlaybackConfig`, `PcmStreamScheduler.setVolume`                                                                       |
| PlaybackConfig.on_retrigger          | enum | What a new speak does while playback runs                                       | interrupt, queue (`config/playback.rs:RetriggerMode`)                             | none                    | interrupt (`config/mod.rs` default)                                                                 | `set_config`                                                                     | `speak_queued_internal`                                                                                                                             |
| PlaybackConfig.streaming_enabled     | bool | Allows streamed PCM playback                                                    | true, false                                                                       | none                    | true (`default_streaming_enabled`)                                                                  | `set_config`                                                                     | `speak_now_internal`, `speak_queued_internal`                                                                                                       |
| DuckConfig.enabled                   | bool | Ducks other apps while a reading plays (Windows and Linux)                      | true, false                                                                       | none                    | true (`DuckConfig::default`)                                                                        | `set_config`                                                                     | `is_duck_effective` (`config/mod.rs`), `audio_duck::listen`                                                                                         |
| DuckConfig.level_percent             | u8   | Target level for other apps, as a percent of their own level                    | 0 to 100. `target_volume` applies `min(100)`                                      | percent                 | 10 (`DuckConfig::default`)                                                                          | `set_config`                                                                     | `audio_duck.rs:target_volume`                                                                                                                       |
| PlaybackConfig.playback_speed, pitch | f32  | Old fields from before profile speed and pitch                                  | Not written (`skip_serializing`)                                                  | none                    | 1.0                                                                                                 | None. Kept for deserializing old files (`config/playback.rs` comment)            | None in playback code                                                                                                                               |

`DUCK_FADE_MS` is a fixed 150 ms in `config/playback.rs:DUCK_FADE_MS`. It is not stored.

Load clamps speed and pitch through `clamp_profile_rates` (`config/mod.rs:350`, called at `:418`). `set_playback_speed` also clamps speed to `SPEED_RANGE` before it saves (`commands/playback.rs`). Save does not check them.

## Duck state file

`audio_duck.rs:state_path` writes `duck-state.json` under the app config directory (`paths.rs:APP_DIR`, `CopySpeech`). It holds a JSON array of entries.

| Field    | Type   | Meaning                                                         | Written by                       | Read by                                        |
| -------- | ------ | --------------------------------------------------------------- | -------------------------------- | ---------------------------------------------- |
| id       | string | Windows audio session id; Linux PipeWire/Pulse sink-input index | `audio_duck.rs:duck_new`         | `restore_all`                                  |
| original | f32    | Session volume before ducking                                   | `duck_new`                       | `restore_all`                                  |
| applied  | f32    | Volume that CopySpeech set                                      | `duck_new`, from `target_volume` | `restore_all`, `user_touched` (tolerance 0.02) |

Lifecycle:

- The worker writes the file when a duck pass changes a session (`write_state`).
- A restore writes an empty list, which removes the file (`write_state(&[])`).
- At worker start, the worker reads the file and restores any leftover entries. `restore_leftover` runs the same check on Windows and Linux.
- The file is plain JSON with no encryption.

## Default-sink routing (Linux)

`audio_route.rs:start` listens to `pactl subscribe` and to `playback-started`. When the desktop's default sink changes (for example Bluetooth speakers connect) or a CopySpeech stream appears, `reconcile` moves CopySpeech's own sink-inputs onto the default sink. Moving them there clears the WirePlumber `stream-properties` `target` entry that would otherwise keep the app on an old output across restarts. Volume `change on sink-input` events from ducking are ignored so they never trigger a move.

## Speech cache (related)

Playback writes the speech cache. History and cache policy sit in [History and cache](../history-cache/README.md).

- Location: the cache directory under `CopySpeech/speech-cache` (`synthesis.rs:speech_cache_dir`).
- Files: `<16 hex digits>.audio` with an optional `.captions.json` sidecar (`save_speech_cache`).
- Budget: 256 MiB (`SPEECH_CACHE_BUDGET_BYTES`). `evict_speech_cache` removes the oldest files first and keeps the newest.

## Runtime state (not stored)

| State                    | Holder                | Bound                                                                                                               | Code                                                                       |
| ------------------------ | --------------------- | ------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------- |
| Control request ids      | Rust registry         | 1 to 128 characters of letters, digits, `.`, `_`, `:`, `-`. Settled entries kept 15 min. Up to 1024 settled entries | `speak_requests.rs:validate_id`, `RETAIN_FOR`, `MAX_SETTLED`, `MAX_ID_LEN` |
| Speaker owner            | Rust                  | One reading id, or 0 for none                                                                                       | `speak_requests.rs:PlaybackOwner`                                          |
| Caption snapshot         | Rust                  | Fresh for 4 s after the last report                                                                                 | `playback_signal.rs:CAPTION_FRESH`                                         |
| Held streamed readings   | Webview stream owner  | At most 4 readings and 32 MiB of base64 characters                                                                  | `playback-store.svelte.ts:MAX_HELD_STREAM_RUNS`, `MAX_HELD_STREAM_BYTES`   |
| Ignored reading ids      | Webview stream owner  | Last 64 dropped, refused, or failed ids                                                                             | `playback-store.svelte.ts:MAX_IGNORED_STREAM_READINGS`                     |
| Rewind fragments         | Webview batch queue   | Last 3 played fragments                                                                                             | `fragment-queue.ts:MAX_REWIND_FRAGMENTS`                                   |
| Scheduler rewind history | Webview PCM scheduler | About 30 s of rendered audio                                                                                        | `pcm-stream.ts:REWIND_HISTORY_SECONDS`                                     |
| Reading durations        | Webview store         | Per fragment, cleared when a reading starts                                                                         | `playback-store.svelte.ts:_readingDurations`                               |

## Retention

- Settings stay until a user changes them.
- `duck-state.json` is removed after a restore. A crash keeps it until the next launch.
- The speech cache keeps up to its 256 MiB budget. Time-based expiry is TBD (owner: TBD).
- Runtime state lasts for the process lifetime. Control request ids expire as listed above.

## Open questions

- Does config save need range checks for speed, pitch, and volume? Only load clamps speed and pitch today. (owner: TBD)
- Which volume range does the UI offer? The backend accepts any u8. (owner: TBD)
- Does `duck-state.json` need an expiry, or only a restore? (owner: TBD)
- Which expiry applies to the speech cache? (owner: TBD)

## See also

[README](README.md) · [States](states.md) · [Flows](flows.md) · [Config](../../operations/config.md) · [Glossary](../../glossary.md)
