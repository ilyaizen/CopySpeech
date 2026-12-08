---
title: History and cache – data
owner: TBD
sources:
  - src-tauri/src/history.rs
  - src-tauri/src/history_manager.rs
  - src-tauri/src/config/output.rs
  - src-tauri/src/config/mod.rs
  - src-tauri/src/commands/history.rs
  - src-tauri/src/commands/tts/synthesis.rs
  - src-tauri/src/paths.rs
  - src/lib/models/history.ts
  - src/lib/stores/history-store.svelte.ts
verified: deb7653
status: current
---

# History and cache – data

This page lists what history and the speech cache store. Where the config file lives is in [config](../../operations/config.md). The sidecar format is in [Captions and HUD](../captions-hud/data.md#caption-sidecar-file).

## Entities

```mermaid
erDiagram
    HISTORY_LOG ||--o{ HISTORY_ENTRY : entries
    HISTORY_ENTRY }o--o| AUDIO_FILE : output_path
    HISTORY_ENTRY }o--o| BATCH : batch_id
    AUDIO_FILE ||--o| CAPTION_SIDECAR : beside
    SPEECH_CACHE_ENTRY ||--|| AUDIO_FILE : is
    HISTORY_CONFIG {
        bool enabled
        string storage_mode
        string persistent_dir
        string auto_delete
        bool cleanup_orphaned_files
    }
    HISTORY_ENTRY {
        string id PK
        string timestamp
        string text
        int text_length
        string tts_engine
        string voice
        string output_path
        int duration_ms
        string batch_id
        bool success
    }
    SPEECH_CACHE_ENTRY {
        string key PK
    }
```

`HISTORY_LOG` lives in `history.json`. `HISTORY_CONFIG` lives in the global config file. A batch is only the shared `batch_id` value. The app has no batch record.

## History settings

Source: `src-tauri/src/config/output.rs` `HistoryConfig`, `AutoDeleteMode`, `StorageMode`.

| Field                            | Type           | Meaning                                                   | Valid values                                                                                                               | Default                                | Written by                                   |
| -------------------------------- | -------------- | --------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------- | -------------------------------------- | -------------------------------------------- |
| `history.enabled`                | bool           | History switch. Needs `general.experimental_enabled` too. | true, false                                                                                                                | false                                  | Settings, `set_config`                       |
| `history.storage_mode`           | enum           | Audio folder kind.                                        | `persistent`, `temp`                                                                                                       | `persistent`                           | Config file. The settings page only reads it |
| `history.persistent_dir`         | path, optional | Audio folder for persistent mode.                         | Any path. `validate` does not check it                                                                                     | none, meaning `<Documents>/CopySpeech` | Settings, `set_config`                       |
| `history.auto_delete`            | enum           | Retention.                                                | `never`, `{ keep_latest: N }` with N from 1 to 50000, `{ after_days: N }` with N from 1 to 365 (`HistoryConfig::validate`) | `keep_latest` 15                       | Settings, `set_config`                       |
| `history.cleanup_orphaned_files` | bool           | Also run the orphan scan during cleanup.                  | true, false                                                                                                                | true                                   | `set_config`                                 |

Fixed values in code:

- `MAX_ENTRIES` is 1000 (`history.rs`). The ring drops its oldest entry at that size.
- The cleanup thread runs every 24 hours, and once at start (`history.rs` `start_cleanup_service`).
- `SPEECH_CACHE_BUDGET_BYTES` is 256 MiB (`synthesis.rs`).

## History entry

Source: `src-tauri/src/history.rs` `HistoryEntry`, written by `add_entry_with_batch`.

| Field                                                            | Type             | Meaning                                                                                           | Valid values                                                                    | Units        | Written by                                |
| ---------------------------------------------------------------- | ---------------- | ------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------- | ------------ | ----------------------------------------- |
| `id`                                                             | string           | Entry id.                                                                                         | `hist_<ms>_<hex>`. The hex part depends only on the millisecond (`generate_id`) | –            | `add_entry_with_batch`                    |
| `timestamp`                                                      | datetime         | Creation time.                                                                                    | UTC                                                                             | –            | Same                                      |
| `text`                                                           | string           | Spoken text after sanitize and post-process. Stored as plain text.                                | Any text                                                                        | –            | Same                                      |
| `text_length`                                                    | int              | Length of `text`.                                                                                 | `text.len()`, so UTF-8 bytes                                                    | bytes        | Same                                      |
| `tts_engine`                                                     | string           | Engine id.                                                                                        | Serde names of `TtsEngine`                                                      | –            | Same                                      |
| `voice`                                                          | string           | Engine voice id.                                                                                  | Engine specific                                                                 | –            | Same                                      |
| `speed`                                                          | float            | Always 1.0.                                                                                       | 1.0                                                                             | factor       | Same                                      |
| `output_format`                                                  | string, optional | Always none.                                                                                      | none                                                                            | –            | Same                                      |
| `output_path`                                                    | string, optional | Audio file path, or the user's export file in file-output mode. None when the audio write failed. | Path                                                                            | –            | Same                                      |
| `duration_ms`                                                    | int              | Audio length from the amplitude envelope.                                                         | 0 or more                                                                       | milliseconds | Same                                      |
| `batch_id`                                                       | string, optional | Groups fragments of one queued reading.                                                           | `batch_<ms>`                                                                    | –            | Queue path only                           |
| `success`                                                        | bool             | Always true.                                                                                      | true                                                                            | –            | Same                                      |
| `attempts`                                                       | int              | Always 1.                                                                                         | 1                                                                               | –            | Same                                      |
| `app_name`, `source`, `filters_applied`, `error_message`, `tags` | various          | Never written.                                                                                    | empty                                                                           | –            | Nothing                                   |
| `metadata`                                                       | map              | Extra keys.                                                                                       | `synthesis_ms`, `fragment_index`, `fragment_total`, `title`                     | ms, index    | Synthesis paths, `rename_history_reading` |

A "reading" in the UI is one entry, or all entries of one `batch_id`.

## History index file

- Path: `dirs::config_dir()` plus `CopySpeech/history.json` (`history.rs` `history_path`).
- Content: the `HistoryLog` as pretty JSON. It has `entries`, a `metadata` block with counters and a `version` of `"1.0"`, and file tracking maps.
- Write: `std::fs::write` of the whole file. There is no temp file, no rename, and no schema check. A process lock (`Mutex<HistoryLog>`) guards memory. The single-instance plugin stops a second app from writing.
- Read: `history::load` at startup. A parse error logs a warning and starts an empty log.

## Audio files

| Kind                      | Folder                                          | Name                                                                                           | Source                               |
| ------------------------- | ----------------------------------------------- | ---------------------------------------------------------------------------------------------- | ------------------------------------ |
| History audio, persistent | `persistent_dir`, else `<Documents>/CopySpeech` | `<engine>-<voice>-<yymmdd-HHMM>.wav`, lowercase. A counter adds `-2`, `-3` for the same minute | `history.rs` `save_audio_to_storage` |
| History audio, temp       | `<temp>/CopySpeech_Generations`                 | Same                                                                                           | Same                                 |
| File output               | The user's output folder                        | The file-output name                                                                           | `synthesis.rs` `handle_file_output`  |
| Speech cache              | `<cache_dir>/CopySpeech/speech-cache`           | `<16 hex digits>.audio`                                                                        | `synthesis.rs` `speech_cache_file`   |
| Sidecar                   | Beside each audio file                          | The audio path plus `.captions.json`                                                           | `src-tauri/src/tts/captions.rs`      |

The minute counter lives in memory (`config/mod.rs` `get_and_increment_minute_counter`). It resets when the app restarts.

Speech cache key: a 64-bit `DefaultHasher` over engine, voice, and text. The text is the post-processed text. The code comment says the hash is not stable across Rust releases. A release change only causes cache misses.

Speech cache size: the budget counts audio plus sidecar bytes. After each write, the oldest files go first until the folder fits. The newest file always stays (`evict_speech_cache`). `read_speech_cache` does not touch file times, so the order is write order, not use order.

## Events and commands

| Name                                           | Kind    | Meaning                                                  | Code                                          |
| ---------------------------------------------- | ------- | -------------------------------------------------------- | --------------------------------------------- |
| `history-updated`                              | event   | The list changed. The store fetches the full list again. | `synthesis.rs`                                |
| `audio-fragment-ready`                         | event   | Replay sends audio and captions to the webview.          | `commands/playback.rs`, `commands/history.rs` |
| `batch:warning`                                | event   | A batch replay found missing fragment files.             | `commands/history.rs` `play_history_batch`    |
| `get_history`                                  | command | Whole entry list, no paging.                             | `commands/history.rs`                         |
| `rename_history_reading`                       | command | Sets `metadata.title`.                                   | `commands/history.rs`                         |
| `delete_history_entry`, `delete_history_batch` | command | Remove entries and files.                                | `commands/history.rs`                         |
| `run_history_cleanup`                          | command | Run retention now.                                       | `commands/history.rs`                         |
| `play_history_entry`, `play_history_batch`     | command | Replay stored audio.                                     | `commands/playback.rs`, `commands/history.rs` |

## Memory only

| State          | Where                                       | Lifetime                                            |
| -------------- | ------------------------------------------- | --------------------------------------------------- |
| Entry list     | `Mutex<HistoryLog>` registered in `main.rs` | Per process. Saved to `history.json` on each change |
| Minute counter | `config/mod.rs`                             | Per process                                         |
| UI list        | `historyStore.items`                        | Per webview                                         |

## Retention

- History entries: kept by `auto_delete`, and by the 1000 entry ring. Audio files follow the entry in most paths. See [states](states.md#findings) for the paths that leave files behind.
- Speech cache: bounded by size only. No age limit. No delete command, and a history delete does not touch it.
- Caption sidecars: follow their audio file.

## Known mismatches

- Settings limits disagree. The settings slider stops at 1000, `validate` allows 50000, and the ring holds 1000 (`history-settings.svelte`, `config/output.rs`, `history.rs`). A value above 1000 has no effect above the ring size.
- `createEmptyHistoryState` in `src/lib/models/history.ts` uses temp storage and keeps 50. The Rust defaults are persistent storage and 15. The store never sets that config.
- A comment in `synthesis.rs` says the cache key uses "sanitized text". The caller passes post-processed text.
- The English text for `enabledDescription` says "small speech cache". The budget is 256 MiB.
- `ValidationError::AutoCleanupInterval*` in `config/mod.rs` has no producer.

### Dead code

- Rust: the whole `src-tauri/src/history_manager.rs`. `main.rs` registers it and loads history a second time for it. No code reads it.
- Rust: `HistoryLog` methods marked `#[allow(dead_code)]`, for example `add_entry`, `add_entry_complete`, and `create_entry` in `history.rs`.
- Commands registered in `main.rs` with no match in `src/`: `list_history`, `search_history`, `get_history_with_metadata`, `get_history_statistics`, `get_orphaned_files`, `get_missing_files`, `verify_all_files`.
- Commands that only dead store methods call: `clear_history`, `copy_history_entry_text`, `get_history_batch`, `speak_history_entry`. > Inferred: the map of the store found no caller for `clearAll`, `copyEntryText`, `getBatch`, and `reSpeakEntry`.
- Frontend: `src/lib/components/history/history-entry.svelte`, `history-search.svelte`, and `history-bulk-actions.svelte` have no importer. Many `models/history.ts` helpers have none either.

## Open questions

- Does the history file need a version check and migration? (owner: engineering)
- Does the entry need real values for `speed` and `output_format`? (owner: product)
- Does the cache key need engine options such as the model id? (owner: engineering)
- Can the dead code go? (owner: engineering)

## See also

[Overview](README.md) · [States](states.md) · [Flows](flows.md) · [Config](../../operations/config.md) · [Glossary](../../glossary.md)
