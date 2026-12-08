---
title: History and cache – overview
owner: TBD
sources:
  - src-tauri/src/history.rs
  - src-tauri/src/history_manager.rs
  - src-tauri/src/commands/history.rs
  - src-tauri/src/commands/tts/synthesis.rs
  - src-tauri/src/commands/playback.rs
  - src-tauri/src/config/output.rs
  - src-tauri/src/config/mod.rs
  - src-tauri/src/paths.rs
  - src-tauri/src/startup_data_guard.rs
  - src/lib/stores/history-store.svelte.ts
  - src/lib/models/history.ts
  - src/lib/utils/history-events.ts
  - src/lib/components/recent-history.svelte
  - src/lib/components/history-page.svelte
  - src/lib/components/settings/history-settings.svelte
  - src/routes/history/**
verified: deb7653
status: current
---

# History and cache

This feature keeps what CopySpeech has spoken. It has two stores that work apart. The **history** is a list of readings with their audio files. The **speech cache** is a folder of audio files that answers a repeated request without a new synthesis.

## What it does

- Records each finished reading as a history entry with its audio – `src-tauri/src/history.rs` `add_entry_with_batch`, `save_audio_to_storage`.
- Lists, renames, replays, restores, and deletes readings – `src-tauri/src/commands/history.rs`, `src-tauri/src/commands/playback.rs` `play_history_entry`.
- Removes old entries on a schedule – `history.rs` `start_cleanup_service`, `cleanup_old_entries`.
- Reuses saved audio for the same engine, voice, and text – `src-tauri/src/commands/tts/synthesis.rs` `find_cached_reading`, `find_cached_speech`.
- Bounds the speech cache by size – `synthesis.rs` `evict_speech_cache`.

History is an Experimental feature. It runs only when `general.experimental_enabled` and `history.enabled` are both true (`AppConfig::is_history_effective`). The speech cache has no switch. It writes and reads with history off.

The sidecar file that holds caption timings is described in [Captions and HUD](../captions-hud/data.md#caption-sidecar-file). This page covers when history and cache write and delete it. Terms follow the [glossary](../../glossary.md).

## Components (C4 level 3)

```mermaid
flowchart TB
    subgraph ui["Main webview"]
        hpage["History page and recent list<br/>history-page.svelte, recent-history.svelte"]
        hstore["History store<br/>history-store.svelte.ts"]
        hset["History settings<br/>history-settings.svelte"]
    end
    subgraph core["Rust core"]
        cmds["History commands<br/>commands/history.rs"]
        play["Replay command<br/>commands/playback.rs"]
        synth["Synthesis paths<br/>commands/tts/synthesis.rs"]
        cache["Speech cache<br/>synthesis.rs save_speech_cache, evict_speech_cache"]
        hist["History log and files<br/>history.rs"]
        clean["Cleanup thread<br/>history.rs start_cleanup_service"]
        cfg["History config<br/>config/output.rs"]
        guard["Startup data guard<br/>startup_data_guard.rs"]
    end
    json[("history.json")]
    audio[("Audio files and sidecars")]
    cdir[("speech-cache folder")]

    hpage --> hstore
    hstore -->|"Tauri commands"| cmds
    hstore -->|"play_history_entry, play_history_batch"| play
    hset -->|"set_config"| cfg
    synth -->|"save and look up"| cache
    synth -->|"add entry"| hist
    cmds --> hist
    play --> hist
    clean --> hist
    hist --> json
    hist --> audio
    cache --> cdir
    guard -->|"checks config at start"| cfg
    hist -->|"history-updated"| hstore
```

| Component          | Responsibility                                                    | Code                                                                                                  |
| ------------------ | ----------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| History log        | Entries in a ring of 1000, file tracking, JSON load and save      | `src-tauri/src/history.rs` `HistoryLog`, `load`, `save`                                               |
| Audio storage      | Write one audio file per entry into the temp or persistent folder | `history.rs` `save_audio_to_storage`                                                                  |
| History commands   | List, rename, delete, batch delete, cleanup                       | `src-tauri/src/commands/history.rs`                                                                   |
| Replay commands    | Play one entry or one batch from its stored file                  | `src-tauri/src/commands/playback.rs` `play_history_entry`; `commands/history.rs` `play_history_batch` |
| Speech cache       | Content-addressed audio files with a 256 MiB budget               | `src-tauri/src/commands/tts/synthesis.rs`                                                             |
| Cache lookup       | Find saved audio by history first, cache second                   | `synthesis.rs` `find_cached_speech_in`, `find_cached_reading`                                         |
| Cleanup thread     | Run retention once at start, then every 24 h                      | `history.rs` `start_cleanup_service`, `run_full_cleanup`                                              |
| History config     | Switch, storage mode, folder, retention                           | `src-tauri/src/config/output.rs` `HistoryConfig`                                                      |
| History store      | UI list, play, rename, delete, restore                            | `src/lib/stores/history-store.svelte.ts`                                                              |
| Startup data guard | Check config files before the app starts                          | `src-tauri/src/startup_data_guard.rs`                                                                 |

`history_manager.rs` holds a second `HistoryManager`. The app registers it in Tauri state, and no code reads it. See [data](data.md#known-mismatches).

## Where data goes

| Data            | Place                                                              | Written when                                 |
| --------------- | ------------------------------------------------------------------ | -------------------------------------------- |
| History index   | `history.json` in the config folder                                | Each entry add, rename, delete, and cleanup  |
| History audio   | Documents folder or a chosen folder (persistent), or a temp folder | Each reading, with history on                |
| Speech cache    | `speech-cache` in the cache folder                                 | Each fresh synthesis, with history on or off |
| Caption sidecar | Next to each audio file above                                      | With the audio, when captions exist          |

Exact paths and fields are in [data](data.md).

## External dependencies

| Dependency   | Used for                             | Code                                                           |
| ------------ | ------------------------------------ | -------------------------------------------------------------- |
| `dirs` crate | Config, cache, and documents folders | `history.rs` `history_path`, `synthesis.rs` `speech_cache_dir` |
| `serde_json` | `history.json` format                | `history.rs` `save`, `load`                                    |
| `chrono`     | Timestamps and file names            | `history.rs` `save_audio_to_storage`                           |
| Tauri events | `history-updated` and replay events  | `synthesis.rs`, `commands/history.rs`                          |

## Depends on and used by

- Gets finished readings from [Playback](../playback/README.md), through the synthesis paths in [Engines](../engines/README.md).
- Gets text from [Text preparation](../text-preparation/README.md). The cache key uses the prepared text.
- Stores and removes caption sidecars for [Captions and HUD](../captions-hud/README.md).
- Reads its settings from [Settings and profiles](../settings-profiles/README.md).
- Feeds replays to [Playback](../playback/README.md).

> Inferred: the sibling links describe roles from the code paths. Each sibling README confirms or corrects its role.

## Open questions

- Which folder must the orphan scan check? It reads a folder the app never writes. See [states](states.md#findings). (owner: engineering)
- Does the speech cache need a purge action or a switch? (owner: product)
- Does a delete need to remove the matching speech-cache copy? (owner: product)
- Does history need a failed-reading record? Nothing writes one today. (owner: product)
- What is the right cap: 1000 entries, or the retention value up to 50000? (owner: product)

## See also

[Data](data.md) · [States](states.md) · [Flows](flows.md) · [Config](../../operations/config.md) · [Glossary](../../glossary.md)
