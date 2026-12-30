---
title: Engines – data
owner: TBD
sources:
  - src-tauri/src/config/tts.rs
  - src-tauri/src/config/mod.rs
  - src-tauri/src/tts/catalog.rs
  - src-tauri/src/tts/cli.rs
  - src-tauri/src/tts/edge.rs
  - src-tauri/src/tts/local_daemon.rs
  - src-tauri/src/commands/tts/voices.rs
  - src-tauri/src/commands/tts/helpers.rs
  - src-tauri/src/commands/install.rs
  - src-tauri/src/paths.rs
  - scripts/engines/copyspeech-piper.py
verified: deb7653
status: current
---

# Engines – data

This page lists what the engine layer stores, reads, and keeps in memory. Profile fields and profile storage belong to [Settings and profiles](../settings-profiles/README.md). Installer writes belong to [Install and updates](../install-and-updates/README.md).

## Entities

```mermaid
erDiagram
    TTS_CONFIG ||--o{ VOICE_PROFILE : "profiles"
    VOICE_PROFILE ||--|| ENGINE_OPTIONS : "engine_options"
    TTS_CONFIG ||--o{ PROVIDER_CREDENTIAL : "one per cloud engine"
    CACHED_VOICE_LIST ||--o{ VOICE_ENTRY : "voices"
    TTS_CONFIG {
        int schema_version
        string active_backend
        string active_profile_id
        int daemon_idle_timeout_secs
    }
    VOICE_PROFILE {
        string id PK
        string engine
        string voice
        float speed
        float pitch
    }
    ENGINE_OPTIONS {
        string engine
        string options
    }
    PROVIDER_CREDENTIAL {
        string engine PK
        string api_key
    }
    CACHED_VOICE_LIST {
        string engine PK
        int fetched_at_ms
        int account
        int schema
    }
    VOICE_ENTRY {
        string id PK
        string label
        string tags
    }
```

`TTS_CONFIG` lives in the global config file. The config doc explains where that file lives: [config](../../operations/config.md). `CACHED_VOICE_LIST` lives in its own file. The other entities are in memory or on disk, as the tables below show.

## Global engine config (`tts` section)

Source: `src-tauri/src/config/tts.rs` `TtsConfig`. Fields marked "no" never reach the saved file. A `skip_serializing` attribute causes this.

| Field                                         | Type    | Saved             | Meaning                                                                 | Valid values or default                                                                                                      | Written by                          |
| --------------------------------------------- | ------- | ----------------- | ----------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- | ----------------------------------- |
| `schema_version`                              | int     | yes               | Migration marker.                                                       | Fresh default is 8 (`TtsConfig::default`).                                                                                   | Migrations, `set_config`            |
| `active_backend`                              | string  | yes               | Active engine id.                                                       | Serde names of `TtsEngine`, such as `kale`, `tontaube-flash`, `openai` (`TtsEngine`). Default `kale` (`TtsEngine::default`). | `set_config`                        |
| `active_profile_id`                           | string  | yes               | Profile used for speech.                                                | Id of an entry in `profiles`. Default `profile-kale-default`.                                                                | `set_active_profile`                |
| `profiles`                                    | list    | yes               | Voice profiles.                                                         | Fresh default seeds Kale TTS - Kenzie, tiny-voca - M2, and Edge-TTS profiles.                                                | Profile commands                    |
| `daemon_idle_timeout_secs`                    | int     | yes               | Idle seconds before a pooled daemon unloads.                            | Default 600. 0 means never unload.                                                                                           | `set_config` (`commands/config.rs`) |
| `<engine>.api_key`                            | string  | yes, if not empty | Provider key for a cloud engine.                                        | Any text. An env var of the same engine wins (`secrets::resolve`).                                                           | `set_config`                        |
| `microsoft.endpoint`                          | string  | yes, if not empty | Microsoft Foundry endpoint.                                             | URL text. Env override is listed in [config](../../operations/config.md).                                                    | `set_config`                        |
| Other fields of cloud structs                 | various | no                | Profile owns these knobs (`skip_serializing`).                          | Not stored in global config.                                                                                                 | Profile commands                    |
| `edge`, `http`                                | structs | no                | Not saved. Load reads them only from older files that still carry them. | See the defaults below.                                                                                                      | Not written                         |
| `command`, `args_template`, `voice`, `preset` | various | no                | Legacy. Read once by migrations.                                        | Not written.                                                                                                                 | Migrations only                     |

Defaults for the two unsaved structs (`src-tauri/src/config/tts.rs`):

- `EdgeTtsConfig::default` voice: `en-US-AvaMultilingualNeural`.
- `HttpTtsConfig::default`: method `POST`, body `{"model":"tts","input":"{text}","voice":"{voice}"}`, response format `wav`, timeout 60 seconds.

## Voice profile

Source: `src-tauri/src/config/tts.rs` `VoiceProfile`. Profiles hold the knobs for one engine.

| Field            | Type             | Meaning                          | Valid values                                                                             | Written by       |
| ---------------- | ---------------- | -------------------------------- | ---------------------------------------------------------------------------------------- | ---------------- |
| `id`             | string           | Profile id.                      | Unique within `profiles`.                                                                | Profile commands |
| `name`           | string           | Display name.                    | Text.                                                                                    | Profile commands |
| `engine`         | string           | Engine id.                       | `TtsEngine` serde names.                                                                 | Profile commands |
| `voice`          | string           | Engine-specific voice id.        | Depends on engine. See [engine kinds](../../architecture/c4-containers.md#engine-kinds). | Profile commands |
| `voice_label`    | string, optional | Display label for the voice.     | Text.                                                                                    | Profile commands |
| `speed`          | float            | Playback speed. Clamped on load. | 0.5 to 2.0 (`SPEED_RANGE`, `config/tts.rs`; clamp in `config/mod.rs`).                   | Profile commands |
| `pitch`          | float            | Pitch shift. Clamped on load.    | 0.75 to 1.35 (`PITCH_RANGE`, `config/tts.rs`; clamp in `config/mod.rs`).                 | Profile commands |
| `engine_options` | typed options    | Engine knobs.                    | See the table below.                                                                     | Profile commands |

## Engine options per profile

Source: `src-tauri/src/config/tts.rs` `ProfileEngineOptions` and the `*EngineOptions` structs. Each engine has one variant.

| Engine (variant)    | Keys                                                                                       | Notes                                                        |
| ------------------- | ------------------------------------------------------------------------------------------ | ------------------------------------------------------------ |
| Local CLI (`Local`) | `command`, `args_template`                                                                 | Runs the command as typed. No allow list.                    |
| HTTP (`Http`)       | `url_template`, `method`, `body_template`, `response_format`, `timeout_secs`               | No headers key. See known mismatches.                        |
| OpenAI              | `model`, `response_format`, `instructions`                                                 |                                                              |
| ElevenLabs          | `model_id`, `output_format`, `stability`, `similarity_boost`, `style`, `use_speaker_boost` |                                                              |
| Cartesia            | `model_id`, `output_format`, `encoding`, `sample_rate`                                     |                                                              |
| Fish Audio          | `model`, `format`                                                                          |                                                              |
| xAI                 | `speed`                                                                                    | Backend clamps to 0.7 to 1.5 (`xai.rs` `XAI_SPEED_RANGE`).   |
| Mistral             | none                                                                                       | Model is pinned in the backend.                              |
| Google Gemini       | `model`, `output_format`                                                                   |                                                              |
| Microsoft           | `endpoint`, `model`, `output_format`                                                       |                                                              |
| Edge-TTS            | `voice`                                                                                    |                                                              |
| Kitten              | `model`, `speed`, `cuda`                                                                   | `speed` is passed to `--speed`.                              |
| Qwen                | `model`, `cuda`                                                                            |                                                              |
| Piper               | `length_scale`, `cuda`                                                                     | `length_scale` has no reader. See known mismatches.          |
| Kokoro              | `speed`, `cuda`                                                                            | `speed` has no reader. See known mismatches.                 |
| Pocket              | `cuda`                                                                                     |                                                              |
| tiny-voca           | none                                                                                       | CPU only.                                                    |
| Kale                | none                                                                                       | CPU only.                                                    |
| NeuTTS Mini         | none                                                                                       | CPU only. Two built-in voices (Arthur, Nora).                |
| Tontaube Flash      | `cuda`                                                                                     |                                                              |
| Legacy bag          | raw map                                                                                    | Kept at load for migration (`ProfileEngineOptions::Legacy`). |

`cuda` defaults to false. When set, `CliTtsBackend::build_args` adds `--device cuda` for engines with a CopySpeech wrapper (`cli.rs` `build_args`).

## Voice cache file

Source: `src-tauri/src/commands/tts/voices.rs` `voice_cache_path`, `store_cached_voices`, `load_cached_voices`.

- Path: `dirs::cache_dir()` plus `CopySpeech/voice-cache.json`.
- Engines with entries: the five engines with `supports_voice_refresh` in `src-tauri/src/tts/catalog.rs` (ElevenLabs, Cartesia, Fish Audio, xAI, Mistral).
- Top level: a map from engine id to one entry.
- Entry fields: `fetched_at_ms` (Unix milliseconds), `account` (64-bit fingerprint of the key in use), `schema` (must equal 1, `VOICE_CACHE_SCHEMA`), `voices` (list).
- Entry is used only when `schema` and `account` both match. A different key makes the entry invisible.
- Write: after a successful fetch. The code writes `voice-cache.json.tmp`, then renames it. A lock serializes read and write.
- Retention: no age limit. The schema comment says entries never expire by age.

> Inferred: `dirs::cache_dir()` resolves to the user cache root for each OS. The exact path depends on the `dirs` crate.

Voice entry fields (`VoiceCatalogEntry` in `src-tauri/src/tts/catalog.rs`): `id`, `label`, `language` (optional), `description` (optional), `gender` (optional), `preview_url` (optional), `tags` (list, empty when missing).

## Engine folders (read side)

Installers write these folders. This feature reads them. Source: `src-tauri/src/commands/install.rs` `engine_dir`, `engine_status`; `src-tauri/src/tts/cli.rs` `wrapper_installed`, `engine_dir`.

Root: `data_local_dir()/CopySpeech/engines/<id>/`. On Windows the root is `%LOCALAPPDATA%\CopySpeech\engines\<id>`.

| Path under the engine folder                                 | Read by                                                 | Meaning                                                                                 |
| ------------------------------------------------------------ | ------------------------------------------------------- | --------------------------------------------------------------------------------------- |
| `manifest.json`                                              | `engine_status`, `wrapper_installed`, `manifest_voices` | Written last by the installer. Its presence marks a finished install.                   |
| `pyproject.toml`                                             | `engine_status`                                         | uv project file. Must exist with the manifest.                                          |
| `scripts/copyspeech-<id>.py`                                 | `wrapper_installed` (`cli.rs`)                          | Wrapper run by `uv run --project`. `first_class_local_cli` only builds the path string. |
| `scripts/copyspeech_wrapper_common.py`                       | Wrappers                                                | Shared helper. Installers copy it from `scripts/lib/`.                                  |
| `voices/<name>.onnx` and `.onnx.json`                        | `copyspeech-piper.py` `resolve_model`                   | Piper voice models.                                                                     |
| `models/kokoro-v1.0-duration.onnx`, `models/voices-v1.0.bin` | `engine_status` for Kokoro                              | Kokoro model files. Both must exist.                                                    |

Edge-TTS has no folder. It runs with `uv run --no-project` (`src-tauri/src/tts/edge.rs` `request`).

Provider-verdict read: `engine_runtime_status` reads `logs_dir()/app_rCURRENT.log` and takes the newest `providers:` line for the engine family (`install.rs` `latest_provider_from_logs`). The read is read-only.

## Temporary files

| Owner               | Path under the OS temp dir                                                                      | Lifetime                                                                                           |
| ------------------- | ----------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------- |
| One-shot CLI run    | `copyspeech-tts-<pid>-<n>/` with `input.txt`, `out.wav`, and optional `out.wav.captions.json`   | Created per run. The folder is removed on drop (`SynthesisFiles`, `cli.rs`).                       |
| Python health check | Same folder pattern                                                                             | Input and output are removed at the end of the check.                                              |
| Edge-TTS            | `copyspeech_edge_input.txt`, `copyspeech_edge_out.mp3`, `copyspeech_edge_out.mp3.captions.json` | Overwritten by the next Edge request. The files stay after a successful run (`edge.rs` `request`). |

## Memory only

| State         | Where                                          | Lifetime                                                          |
| ------------- | ---------------------------------------------- | ----------------------------------------------------------------- |
| Daemon pool   | `SLOTS` in `src-tauri/src/tts/local_daemon.rs` | Per process. Cleared at exit by `shutdown`.                       |
| Daemon key    | Field `key` in the pool                        | Command plus serve args joined by a control character. Not saved. |
| Edge cooldown | `COOLDOWN` in `src-tauri/src/tts/edge.rs`      | Per process. Resets on restart (module header).                   |
| Stream chunks | Unbounded channel in `ChunkStream`             | Per stream. Callers keep the audio, not the channel.              |

## Known mismatches

- HTTP headers: no current code writes `HttpTtsConfig.headers` (`config/tts.rs`). `TtsConfig.http` is not saved, and `HttpEngineOptions` has no headers key. HTTP requests carry no custom headers, unless an older config file still holds `http.headers`: load reads it and `http.rs` `synthesize` sends it. The [public engine doc](../../engines.md#http-servers) says headers are per profile.
- Piper voice folder: `copyspeech-piper.py` reads `<engine>/voices/`. The Piper branch of `CliTtsBackend::health_check` checks `~/piper-voices` (`cli.rs` `data_dir`). The footer check (`test_tts_engine` in `health.rs`) calls `health_check`, so it can fail while the voices sit in the engine folder. The Local Setup test (`test_local_engine`) synthesizes through the wrapper and does not hit this path.
- Unread option keys: `PiperEngineOptions.length_scale` and `KokoroEngineOptions.speed` have no reader in `src-tauri/src`. The catalog exposes neither key (`catalog.rs`). Their comments say they are "exposed per spec".

## Open questions

- Does the HTTP engine need custom headers? If yes, which field carries them? (owner: product)
- Does the voice cache need an age limit? (owner: product)
- Which Piper voice folder is correct: the engine folder or `~/piper-voices`? (owner: engineering)
- Keep or remove `length_scale` and Kokoro `speed`? (owner: engineering)
- Does a profile with no `engine` field need the Kokoro fallback from `VoiceProfile::default`? (owner: engineering)
- What retention applies to the Edge-TTS temporary files? (owner: engineering)

## See also

[Overview](README.md) · [States](states.md) · [Flows](flows.md) · [Config](../../operations/config.md) · [Glossary](../../glossary.md)
