---
title: History and cache – flows
owner: TBD
sources:
  - src-tauri/src/history.rs
  - src-tauri/src/commands/history.rs
  - src-tauri/src/commands/playback.rs
  - src-tauri/src/commands/tts/synthesis.rs
  - src-tauri/src/main.rs
  - src-tauri/src/startup_data_guard.rs
  - src/lib/stores/history-store.svelte.ts
  - src/lib/models/history.ts
verified: deb7653
status: current
---

# History and cache – flows

Four flows cover the critical paths: save after a reading, cache hit or miss, replay, and delete or retention. A short startup list follows them. Synthesis and playback steps are in [Engines flows](../engines/flows.md) and [Playback flows](../playback/flows.md).

## Save after a reading

Each speak path saves its audio to the cache. With the history gate on, it also saves a history entry. The diagram shows the queued order (cache, then history, one entry per fragment). The speak-now path writes the history entry first, then the cache (`synthesis.rs`, about lines 2203–2230).

```mermaid
sequenceDiagram
    autonumber
    participant Synth as synthesis.rs
    participant Cache as speech cache
    participant Store as history.rs
    participant Disk as Disk
    participant UI as History store
    Synth->>Synth: fresh fragment audio, emit to playback
    Synth->>Cache: save_speech_cache with engine, voice, text
    Cache->>Disk: write audio, write sidecar
    Cache->>Disk: evict_speech_cache when over 256 MiB
    alt history gate on and not a replay
        Synth->>Store: save_audio_to_storage
        Store->>Disk: write wav and sidecar
        alt audio write fails
            Store-->>Synth: none, text-only entry
        end
        Synth->>Store: add_entry_with_batch
        Store->>Store: lock log, add, drop oldest at 1000
        Store->>Disk: write history.json
        Note over Store: a save error is logged only
        Synth-->>UI: history-updated
        UI->>Synth: get_history, full list
    end
```

| Step             | Code                                                                                                                                |
| ---------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| Queue path       | `synthesis.rs` `speak_queued_internal`. An abort before the save returns without saving the in-flight fragment                      |
| Speak-now path   | `synthesis.rs` `handle_playback_output` saves one joined entry for the whole reading                                                |
| File-output mode | Speak-now writes the user's file. The entry holds that path. The cache saves a copy                                                 |
| Cache write      | `synthesis.rs` `save_speech_cache`, `evict_speech_cache`                                                                            |
| History write    | `synthesis.rs` `save_to_history_storage`, `add_history_with_metadata`; `history.rs` `save_audio_to_storage`, `add_entry_with_batch` |

Failure paths:

- A cache write error logs a warning and the reading goes on.
- A history audio write error leaves a text-only entry (E2 in [states](states.md)).
- A `history.json` save error logs an error. The entry stays in memory only.
- An error in the middle of a batch leaves the earlier fragments saved.
- Each fresh queued fragment is written twice: one history file and one cache file.

## Cache hit or miss

`speak_now` looks for saved audio before it asks an engine. The `regenerate_now` command skips the lookup.

```mermaid
sequenceDiagram
    autonumber
    participant Synth as speak_now_internal
    participant Hist as history log
    participant Cache as speech cache
    participant Eng as Engine
    participant Play as Playback
    Synth->>Synth: post-process the text
    Synth->>Hist: find_cached_reading, newest entry with same text, voice, engine
    alt history gate on and file exists
        Hist-->>Synth: audio and sidecar
    else no history match
        Synth->>Cache: read_speech_cache by hash of engine, voice, text
        alt cache file exists
            Cache-->>Synth: audio and sidecar
        else miss
            Synth->>Synth: paginate and look up each fragment
        end
    end
    alt every fragment found
        Synth->>Play: replay_saved_audio, no new entry
    else something missing
        Synth->>Eng: synthesize
        Eng-->>Synth: audio
        Synth->>Cache: save_speech_cache
    end
```

| Step          | Code                                                                                                                    |
| ------------- | ----------------------------------------------------------------------------------------------------------------------- |
| Lookup order  | `synthesis.rs` `find_cached_speech_in`: history first when the gate is on, cache second                                 |
| Whole reading | `find_cached_reading`: one entry with this text, else every fragment that `speak_queued` makes, joined in order         |
| Hit           | `replay_saved_audio`. No streaming and no telemetry.                                                                    |
| Queue path    | `speak_queued_internal` has no saved-audio lookup. Lookups run only in `speak_now_internal` and `synthesize_paginated`. |

A history entry matches only when it has `success`, the same text, voice, and engine, and its audio file still exists. A cache file with no sidecar replays without captions.

> Inferred: a restore sends the joined fragment text with blank lines to `speak_now`. A whole-reading hit is then unlikely, and fragment hits depend on the same pagination.

Two details differ from the code comments:

- In file-output mode, a hit runs the file-output branch first. It adds an entry and rewrites the cache. The comment on `replay_saved_audio` says "no new entry".
- The cache key uses post-processed text, not sanitized text.

## Replay from history

```mermaid
sequenceDiagram
    autonumber
    actor User
    participant Store as History store
    participant Play as play_history_entry
    participant Disk as Disk
    participant Wv as Playback store
    User->>Store: play one reading
    Store->>Play: play_history_entry or play_history_batch
    Play->>Disk: read output_path
    alt file missing
        Play-->>Store: error, or batch warning
    else file found
        Play->>Disk: read sidecar
        Play-->>Wv: audio-fragment-ready with audio and captions
    end
    User->>Store: restore a reading
    Store->>Store: historyProfile picks the profile for engine and voice
    Store->>Play: plain restore sets the profile and saves config. regenerate=1 calls regenerate_now
```

| Step     | Code                                                                                                                                        |
| -------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| Single   | `commands/playback.rs` `play_history_entry`. The UI calls `show_hud_for_playback` first                                                     |
| Batch    | `commands/history.rs` `play_history_batch`. Refuses when the player is busy. Sorts by fragment index. A missing file raises `batch:warning` |
| Restore  | `src/lib/models/history.ts` `historyProfile`. Throws when no profile has the engine and voice                                               |
| Re-speak | `synthesis.rs` `speak_history_entry` uses the active engine with the saved voice id. No UI caller                                           |

A replay claims playback without a reading id. It can play between fragments of a live queued reading by design (comment on `play_history_batch`).

## Delete and retention

```mermaid
sequenceDiagram
    autonumber
    actor User
    participant Cmd as commands/history.rs
    participant Log as history log
    participant Disk as Disk
    participant Clean as cleanup thread
    User->>Cmd: delete_history_entry
    Cmd->>Cmd: no playing-entry check; the UI blocked the delete while playback is busy
    Cmd->>Log: remove entry from memory
    Cmd->>Disk: write history.json
    alt save fails
        Cmd-->>User: error, memory already changed
    else saved
        Cmd->>Disk: remove audio file and sidecar
    end
    Clean->>Clean: at start, then every 24 h
    Clean->>Clean: skip when the gate is off
    Clean->>Log: cleanup_orphaned_files, when enabled
    Clean->>Log: cleanup_old_entries by auto_delete
    Clean->>Disk: remove files, then save history.json
```

| Step         | Code                                                                                                                                                      |
| ------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Delete one   | `commands/history.rs` `delete_history_entry`. `recent-history.svelte` blocks the delete while `playbackBusy` (menu item disabled, `confirmDelete` throws) |
| Delete batch | `commands/history.rs` `delete_history_batch`                                                                                                              |
| Retention    | `history.rs` `cleanup_old_entries`, `run_full_cleanup`, `start_cleanup_service`                                                                           |
| Manual run   | `commands/history.rs` `run_history_cleanup`                                                                                                               |
| Orphan scan  | `history.rs` `cleanup_orphaned_files`, `HistoryLog::get_orphaned_files`. It scans the wrong folder. See [states](states.md#findings)                      |

The cache copy is never part of these steps. Delete and retention leave the matching speech cache files in place, so a repeat of the same text can still replay.

## Startup

1. `main.rs` migrates the old `CopySpeak` folder to `CopySpeech` (`paths.rs`).
2. `startup_data_guard.rs` checks the config files. Invalid data shows a dialog and exits with code 1. A missing file is fine.
3. `history::load` reads `history.json`. A parse error starts an empty log.
4. `main.rs` loads history a second time for the unused `HistoryManager`.
5. `history::start_cleanup_service` starts. Its first cycle runs at once.

## Open questions

- Does a failed `history.json` save need to stop a delete before the memory change? (owner: engineering)
- Does restore need to keep the profile speed? (owner: product)

## See also

[Overview](README.md) · [Data](data.md) · [States](states.md) · [Playback flows](../playback/flows.md) · [Glossary](../../glossary.md)
