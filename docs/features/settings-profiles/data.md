---
title: Settings and profiles – data
owner: TBD
sources:
  - src-tauri/src/config/mod.rs
  - src-tauri/src/config/tts.rs
  - src-tauri/src/config/general.rs
  - src-tauri/src/secrets.rs
  - src/lib/types.ts
verified: deb7653
status: current
---

# Settings and profiles – data

The app stores all settings in one JSON file. There is no database. The in-memory copy lives in a Tauri state wrapper, `Mutex<AppConfig>`.

## Storage

| Item              | Value                                                               | Code                          |
| ----------------- | ------------------------------------------------------------------- | ----------------------------- |
| File              | `config.json` in the platform config directory, under `CopySpeech/` | `src-tauri/src/config/mod.rs` |
| Format            | JSON, serialized with serde                                         | `src-tauri/src/config/mod.rs` |
| Schema version    | `TtsConfig.schema_version`, current value 8                         | `src-tauri/src/config/tts.rs` |
| App version stamp | `CONFIG_VERSION`, written on every save                             | `src-tauri/src/config/mod.rs` |

> Inferred: the app version stamp and the schema version change for different reasons. The stamp follows the app release. The schema version follows the data format.

## AppConfig

`AppConfig` holds one object for each feature area.

| Field          | Scope  | Holds                                                                                 |
| -------------- | ------ | ------------------------------------------------------------------------------------- |
| `version`      | Global | App version stamp                                                                     |
| `general`      | Global | Locale, theme, interface font, launch at login, experimental switch, auto-save option |
| `trigger`      | Global | Double-copy window, listening, hotkey trigger                                         |
| `tts`          | Mixed  | Profiles, active profile id, per-engine credentials and endpoints                     |
| `playback`     | Global | Volume, retrigger rule, ducking, streaming                                            |
| `hud`          | Global | Caption window options                                                                |
| `output`       | Global | Output file settings                                                                  |
| `sanitization` | Global | Text cleanup rules                                                                    |
| `pagination`   | Global | Long-text splitting                                                                   |
| `history`      | Global | Storage mode and retention                                                            |
| `hotkey`       | Global | Global shortcut                                                                       |
| `post_process` | Global | Language model provider templates and keys                                            |

Code: `src-tauri/src/config/mod.rs`, struct `AppConfig`.

## Profiles

`TtsConfig` holds the list of profiles and the active choice.

- `profiles` – the list of `VoiceProfile` values.
- `active_profile_id` – the id of the profile in use.

`VoiceProfile` fields:

| Field                       | Meaning                                  |
| --------------------------- | ---------------------------------------- |
| `id`, `name`, `description` | Identity and labels                      |
| `engine`                    | Engine kind, for example Kokoro or Edge  |
| `voice`, `voice_label`      | Voice id and its display name            |
| `speed`, `pitch`            | Playback shape values, clamped on load   |
| `effects`                   | Effect settings for this profile         |
| `post_process`              | Post-processing choice for this profile  |
| `text_processing`           | Text handling choices                    |
| `engine_options`            | Engine-specific options, a free-form map |

Code: `VoiceProfile` in `src-tauri/src/config/tts.rs`. A fresh install seeds three profiles (`src-tauri/src/config/tts.rs` lines 1542–1550): tiny-voca - M2 is active, with Kale TTS - Kenzie and Edge also present. A missing field in a saved profile falls back to the Kokoro value from `VoiceProfile::default` (`config/tts.rs` lines 1095–1097).

### Per profile and global

- Per profile: every `VoiceProfile` field.
- Global: all other `AppConfig` areas, including `post_process` templates and the credentials under `tts`.

## Credentials

Keys can come from two places:

- A `.env` file, read at startup – `src-tauri/src/secrets.rs`. When set, the environment value is used.
- The `api_key` field of an engine's section in `config.json`.

`set_config` removes a stored key when it equals the environment value – `src-tauri/src/commands/config.rs`. `get_env_key_sources` reports which engines take their key from the environment. It returns only engine names and variable names – `src-tauri/src/commands/config.rs`.

## Validation

| Function              | Checks                                   | Called from                     |
| --------------------- | ---------------------------------------- | ------------------------------- |
| `AppConfig::validate` | Trigger, TTS, HUD, history, hotkey       | `set_config`, `validate_config` |
| `TtsConfig::validate` | Active profile's engine and its settings | Same                            |

`config::save` does not call `validate`. Load does not call `validate`. Speed and pitch clamp on load only – `src-tauri/src/config/mod.rs`.

## Migrations

Migrations run on load, in order, only when `schema_version` is below the step's number. Steps 3 to 8 live in `src-tauri/src/config/mod.rs` and `src-tauri/src/config/tts.rs`. Migrated values reach the file on the next save. Load does not write them back.

## Fields not written to disk

Legacy fields stay in the model for reading old files. They are not serialized:

- `TtsConfig.preset`, `command`, `args_template`, `voice`.
- `TtsConfig.edge` and `TtsConfig.http`.
- `playback.playback_speed` and `playback.pitch`.

## Profile export format

A profile export file holds one profile object. A config export holds the whole `AppConfig` object. Both are plain JSON. Typed keys appear in a config export.

## See also

[Flows](flows.md) · [States](states.md) · [README](README.md)
