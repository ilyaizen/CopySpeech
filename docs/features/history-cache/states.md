---
title: History and cache – states
owner: TBD
sources:
  - src-tauri/src/history.rs
  - src-tauri/src/commands/history.rs
  - src-tauri/src/commands/tts/synthesis.rs
  - src-tauri/src/config/output.rs
  - src-tauri/src/config/mod.rs
  - src-tauri/src/paths.rs
  - src/lib/components/recent-history.svelte
  - src/lib/stores/history-store.svelte.ts
  - src/lib/utils/history-events.ts
  - src/routes/layout-startup.ts
verified: deb7653
status: current
---

# History and cache – states

Four things have a lifecycle: the history entry, the speech cache entry, the history gate, and the batch.

## History entry

```mermaid
stateDiagram-v2
    [*] --> Saved : reading finished, audio written
    [*] --> TextOnly : reading finished, audio write failed
    Saved --> Saved : rename
    TextOnly --> TextOnly : rename
    Saved --> Deleted : delete entry or batch
    Saved --> Deleted : retention removes it
    Saved --> Dropped : ring is full
    TextOnly --> Deleted : delete or retention
    TextOnly --> Dropped : ring is full
    Deleted --> [*]
    Dropped --> [*]
```

"Deleted" removes the entry, its audio file, and its sidecar. "Dropped" removes only the entry. The audio file stays on disk.

| ID  | From              | To       | Trigger                  | Guard                                                                                                           | Code                                                                                                     |
| --- | ----------------- | -------- | ------------------------ | --------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------- |
| E1  | none              | Saved    | A reading finishes       | History gate on. Audio write succeeds.                                                                          | `history.rs` `save_audio_to_storage`, `add_entry_with_batch`; `synthesis.rs` `add_history_with_metadata` |
| E2  | none              | TextOnly | A reading finishes       | History gate on. The audio write fails, so `output_path` is none. A write error logs and the entry still saves. | `history.rs` `save_audio_to_storage`                                                                     |
| E3  | Saved or TextOnly | same     | `rename_history_reading` | Entry exists. Sets `metadata.title`.                                                                            | `commands/history.rs`                                                                                    |
| E4  | Saved             | Deleted  | `delete_history_entry`   | The entry is not the one playing. Removes it from memory, saves `history.json`, then deletes the files.         | `commands/history.rs`                                                                                    |
| E5  | Saved             | Deleted  | `delete_history_batch`   | Removes every entry with the `batch_id`, saves, then deletes the files                                          | `commands/history.rs`                                                                                    |
| E6  | Saved             | Deleted  | Retention                | `keep_latest N` keeps the newest N entries. `after_days N` drops older entries. Files go first, then the save.  | `history.rs` `cleanup_old_entries`                                                                       |
| E7  | Any               | Dropped  | A new entry arrives      | The ring holds 1000 entries (`MAX_ENTRIES`). It drops the oldest and unlinks its tracking.                      | `history.rs` `HistoryLog::add`                                                                           |
| E8  | Saved             | Saved    | Replay                   | None. Replay changes nothing.                                                                                   | `commands/playback.rs` `play_history_entry`                                                              |

At `c42b01a` the playing-entry guard in E4 never matches: no code in `src-tauri/src` records a playing entry id, so deleting an entry that is playing is not refused by this check.

No code creates a failed entry. `success` is always true and `attempts` is always 1 (`add_entry_with_batch`). The UI branches for failed readings cannot run.

## Speech cache entry

```mermaid
stateDiagram-v2
    [*] --> Written : fresh synthesis
    Written --> Written : same key synthesized again
    Written --> Evicted : cache over budget and entry is oldest
    Evicted --> [*]
```

| ID  | From            | To      | Trigger                                             | Guard                                                                                                        | Code                                |
| --- | --------------- | ------- | --------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ | ----------------------------------- |
| C1  | none or Written | Written | A fresh audio result for an engine, voice, and text | Not a cache hit. Always runs, with history on or off. A failed write logs a warning and stops.               | `synthesis.rs` `save_speech_cache`  |
| C2  | Written         | Written | A cache hit                                         | None. A hit does not change the file time.                                                                   | `synthesis.rs` `read_speech_cache`  |
| C3  | Written         | Evicted | After each write                                    | Total bytes (audio plus sidecar) above 256 MiB. Oldest write time goes first. The newest entry always stays. | `synthesis.rs` `evict_speech_cache` |

A history delete, a clear, or retention does not touch the cache. No setting or command removes cache files by hand.

## History gate

The gate is `is_history_effective`: Experimental on and `history.enabled` on.

| Gate | Effect                                                                                                                                                               |
| ---- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Off  | No new entries. No history audio writes. The cleanup thread skips each cycle and deletes nothing (`start_cleanup_service`). The speech cache still writes and reads. |
| On   | All of the above run.                                                                                                                                                |

> Inferred: replay and delete commands do not check the gate, so they work with the gate off. The UI hides them.

## Batch

A batch is the set of entries that share one `batch_id`. A multi-fragment queued reading creates it. Each fragment saves as its own entry, one at a time.

| State    | Meaning                                                                |
| -------- | ---------------------------------------------------------------------- |
| Complete | Every fragment up to `fragment_total` has an entry and a file.         |
| Partial  | An error, an abort, retention, or a missing file left fewer fragments. |

The UI shows `fragment_total` parts. Playback skips a missing part. A batch replay sends the `batch:warning` event for missing files (`commands/history.rs` `play_history_batch`). Retention counts entries, not readings, so it can cut the early part of a long reading.

## Implicit machines

Static reading at c42b01a. The sections above were marked verified at deb7653 and are not re-verified here. Full catalog: [implicit state machines](../implicit-state-machines.md).

### Cleanup, rename and store

#### HS-10 Optimistic list mutation

Status: undocumented.
Initial state: Loaded list.
Transitions:

- updateItem [id found] -> merges fields, recomputes statistics, stamps time; absent id -> ignored.
- deleteItem -> invokes then filters only on success.
- deleteItems -> invokes each sequentially, accumulates errors, throws before any local filter when one fails so successful backend deletions stay visible.
- deleteBatch -> filters by batch on success; clearAll -> also clears events; rename -> mirrors metadata on every item of that reading.

Effects: None emit or reload; external history-updated refresh owns later replacement.
Reset and error: Partial failure throws before any local filter; docs describe memory-only UI list and backend deletes, not local mutation or partial-failure policy.
Code: `src/lib/stores/history-store.svelte.ts:151-235`; `src/lib/stores/history-store.svelte.ts:384-398`; `src/lib/components/recent-history.svelte:159-163`; `src/lib/components/recent-history.svelte:177-179`; `src/lib/utils/history-events.ts:38-40`.
Docs: `docs/features/history-cache/data.md:135-141`; `docs/features/history-cache/data.md:131-134`.

#### HS-11 History event listener lifecycle and gate cache

Status: undocumented.
Initial state: listeners null, historySaves null.
Transitions:

- Start outside Tauri -> returns.
- Otherwise -> one shared promise registers history-updated -> refresh, speak-request -> skip only when gate cached false else 100 ms timeout refresh, config-changed -> reread gate.
- Import or listen error -> logs and caches whatever registered.
- After await, gate read -> fires unawaited; read failure -> stores null and logs.
- Stop -> takes pending promise, nulls field before await, unlistens; restart -> registers anew; stop -> leaves gate cache.

Effects: Docs list events and refresh, not registration, failure or gate caching.
Reset and error: Read failure stores null and logs; stop leaves gate cache.
Code: `src/lib/utils/history-events.ts:12-72`; `src/routes/layout-startup.ts:51-51`; `src/routes/layout-startup.ts:84-84`.
Docs: `docs/features/history-cache/data.md:122-133`.
Note: Secondary for refresh triggering; HS-09 (catalog only) is canonical for load state.

#### HS-14 Bulk selection and delete confirmation

Status: undocumented.
Initial state: Selection empty.
Transitions:

- readings -> derive from grouped, filtered, limit-sliced rows.
- Checkbox -> toggles id; select-all -> replaces with visible ids or clears; indeterminate -> when some visible selected.
- selectedReadings -> intersects selection with visible rows; hidden selected ids -> persist across filter changes, while select-all replaces them with the visible ids; delete-selected -> opens visible selected list, row delete -> opens one.
- Dialog -> open while list nonempty; close -> clears list.
- Confirm -> copies list, clears it immediately, returns if empty; runAction -> refuses when playbackBusy; loop -> deletes batch or entry per reading, dropping each id from selection after success; mid-loop failure -> stops remaining with error while dialog already closed.

Effects: Docs cover backend deletes and stop-before-delete, not selection or confirmation state.
Reset and error: Mid-loop failure stops with error after dialog closed.
Code: `src/lib/components/recent-history.svelte:106-116`; `src/lib/components/recent-history.svelte:151-167`; `src/lib/components/recent-history.svelte:240-265`; `src/lib/components/recent-history.svelte:437-459`; `src/lib/components/recent-history.svelte:85-105`; `src/lib/components/recent-history.svelte:120-126`; `src/lib/components/recent-history.svelte:295-298`; `src/lib/components/recent-history.svelte:392-392`.
Docs: `docs/features/history-cache/flows.md:150-184`.

### Route gate, row lock and replay

#### HS-13 Reading-row action lock

Status: undocumented.
Initial state: Idle `actionInProgress` null.
Transitions:

- Row action -> runAction sets reading id, clears actionError and message.
- Success -> sets message and calls onSuccess; throw -> sets string error and onError; finally -> clears id.
- busy derived from non-null -> disables select-all, row checkboxes, delete-selected, restore click, play button, menu trigger and rename dialog submit; row checkbox and restore also require not playbackBusy.

Effects: One action at a time across readings; docs omit the UI lock and its error routing.
Reset and error: Finally clears id; throw routes error and onError.
Code: `src/lib/components/recent-history.svelte:110-126`; `src/lib/components/recent-history.svelte:240-265`; `src/lib/components/recent-history.svelte:289-305`; `src/lib/components/recent-history.svelte:340-362`; `src/lib/components/recent-history.svelte:430-434`.
Docs: `docs/features/history-cache/flows.md:150-167`.

## Findings

- **Orphan scan checks the wrong folder.** `get_orphaned_files` reads `history_dir()`, which is `<config>/CopySpeech/history` (`history.rs`). `save_audio_to_storage` writes to the temp or documents folder. No code writes to the scanned folder. The `cleanup_orphaned_files` setting does nothing for real audio.
- **Audio outlives its entry.** The ring drop (E7) removes the entry and keeps its audio file. With `auto_delete` set to `never` and more than 1000 readings, audio files grow without a limit. The cleanup that removes files is the orphan scan, and it checks the wrong folder.
- **Delete and save order can split memory and disk.** E4 and E5 remove entries from memory, then call `history::save(...)?`. When the save fails, the command returns an error. Memory has lost the entry, `history.json` still lists it, and the audio file stays. E6 does the reverse: it deletes files first and saves after, so a failed save leaves entries that point at deleted files.
- **Tracking maps go stale.** E4, E5, and E6 do not call `unlink_file` or update the tracking maps and counters in `HistoryLog`. Only the ring drop (E7) does.
- **Writes are not atomic.** `history::save` and `save_speech_cache` call `std::fs::write` on the final path. A crash during a write leaves a partial file. A broken `history.json` makes the next start use an empty log (`history::load`). A partial cache file replays without a check (`read_speech_cache`).
- **Same-minute name reuse.** The name counter lives in memory. After a restart in the same minute, `save_audio_to_storage` can pick an unsuffixed name that exists. `std::fs::write` then overwrites the older file, and its entry plays the new audio.
- **Id and batch collisions.** The random part of `generate_id` is a function of the millisecond. Two entries in the same millisecond get the same id. `batch_<ms>` has the same limit.
- **Cache key is narrow.** The key covers engine, voice, and post-processed text. It leaves out the model id and any speed baked into the engine request. A model change keeps the old cache hit. > Inferred: LLM post-process output differs between runs, so those readings miss the cache.
- **Cache eviction follows write order.** A hit does not touch the file time. A file played often can be evicted before a file written later and never played.
- **A file-output entry holds the export path.** > Inferred: deleting that entry, or retention, deletes the user's exported file, because both delete `output_path`.
- **`persistent_dir` has no check.** `validate` checks only `auto_delete`. `save_audio_to_storage` ignores a `create_dir_all` error. A voice name with a path separator becomes part of the file name.
- **Restore resets speed.** > Inferred: `add_entry_with_batch` stores `speed` as 1.0, and `historyProfile` copies that value into the profile. Restoring a reading sets the profile speed to 1.0.
- **Old install paths.** The startup migration renames the `CopySpeak` folder (`paths.rs`). The config rewrite covers `config.json` only. > Inferred: audio paths in `history.json` that point into the old folder break.

## Open questions

- Which folder must the orphan scan check? (owner: engineering)
- Does a delete need to save first or delete first? (owner: engineering)
- Does the ring drop need to remove the audio file? (owner: product)
- Does the cache need use-order eviction? (owner: engineering)

## See also

[Overview](README.md) · [Data](data.md) · [Flows](flows.md) · [Glossary](../../glossary.md)
