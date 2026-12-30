---
title: Captions and HUD – states
owner: TBD
sources:
  - src-tauri/src/hud.rs
  - src-tauri/src/playback_signal.rs
  - src-tauri/src/main.rs
  - src-tauri/src/audio/player.rs
  - src-tauri/tauri.conf.json
  - src/routes/hud/+page.svelte
  - src/lib/stores/hud-store.svelte.ts
  - src/lib/stores/playback-store.svelte.ts
  - src/lib/composables/use-hud-events.ts
  - src/lib/components/hud-overlay.svelte
  - src/lib/utils/caption-glide.ts
verified: deb7653
status: current
---

# Captions and HUD – states

Five things have a lifecycle: the native HUD window, the HUD content, the audible-run latch, the caption clock, and the caption snapshot. The first has a different shape on each OS.

## Native HUD window

The window `hud` is defined in `src-tauri/tauri.conf.json` with `visible: false`. No code creates it later. Startup parks it, and each `show_*` function in `src-tauri/src/hud.rs` brings it on screen.

```mermaid
stateDiagram-v2
    [*] --> Created
    Created --> Parked : startup park on Windows or Linux
    Created --> OnScreen : first show on macOS
    Parked --> OnScreen : show function
    OnScreen --> Parked : hide_hud or hud stop on Linux
    OnScreen --> OnScreen : show function repositions
```

"Parked" means moved to (-10000, -10000) on Windows and hidden on Linux. macOS has no park step.

| ID  | From     | To               | Trigger                                                                               | Guard                                                                                    | Code                                        |
| --- | -------- | ---------------- | ------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------- | ------------------------------------------- |
| W1  | Created  | Parked (Windows) | App setup                                                                             | Not macOS. Sets click-through, moves off screen, then shows.                             | `hud.rs` `park_at_startup`; `main.rs` setup |
| W2  | Created  | Parked (Linux)   | App setup                                                                             | Shows once to realize the window. A thread waits 150 ms, sets click-through, then hides. | `hud.rs` `park_at_startup`                  |
| W3  | Created  | OnScreen (macOS) | First show function                                                                   | macOS skips `park_at_startup` (`cfg(not(target_os = "macos"))`).                         | `hud.rs` `show_hud` and siblings            |
| W4  | Parked   | OnScreen         | `show_hud`, `show_hud_synthesizing`, `show_hud_playback`, `show_hud_clipboard_copied` | `is_hud_effective` is true                                                               | `hud.rs`                                    |
| W5  | OnScreen | OnScreen         | Another show function                                                                 | Same guard. Moves the window again.                                                      | `hud.rs` `position_hud_window`              |
| W6  | OnScreen | Parked           | `hide_hud`                                                                            | None                                                                                     | `hud.rs` `hide_hud`, `move_hud_offscreen`   |
| W7  | OnScreen | Parked (Linux)   | Global `hud:stop` event                                                               | Linux only                                                                               | `hud.rs` `listen_for_stop`; `main.rs` setup |

On Windows, `park_at_startup` calls `show()` once and the show functions never call it. The HUD page also calls `show()` when it mounts (`src/routes/hud/+page.svelte`). A comment there calls this a WebView2 first-paint workaround. Other platforms call `show()` inside each show function.

Each show function sets click-through (`set_ignore_cursor_events(true)`). Nothing sets it back.

### Positioning

`position_hud_window` runs in this order (`hud.rs`):

1. On Linux, try layer-shell anchors. It runs on the main thread, because GTK calls panic elsewhere. When anchors do not apply, it falls through.
2. Pick the primary monitor, else the first monitor, else assume 1920 by 1080.
3. Compute a preset position with a 16 px margin. Bottom presets also subtract 48 px.
4. Call `set_position`.

### Who calls `hide_hud`

Only two callers exist: the Rust audio player when `is_playing` goes from true to false (`src-tauri/src/audio/player.rs`), and the preview command `test_show_hud` (`src-tauri/src/commands/playback.rs`). Playback runs in the webview, so the audio player does not report that transition during a normal reading. See the findings below.

## HUD content

`hud-store.svelte.ts` holds what the overlay draws. The overlay root has `opacity: 0` and gets `visible` when `isVisible` is true (`hud-overlay.svelte`).

```mermaid
stateDiagram-v2
    [*] --> Hidden
    Hidden --> Synthesizing : hud synthesizing
    Hidden --> Playing : hud start or hud caption
    Synthesizing --> Playing : hud start, playback start, or active caption
    Playing --> Paused : caption paused or toggle pause
    Paused --> Playing : caption not paused or toggle pause
    Synthesizing --> Hidden : hud stop
    Playing --> Hidden : hud stop
    Paused --> Hidden : hud stop
    Hidden --> Toast : hud clipboard copied
    Toast --> Hidden : toast timer ends
```

| ID  | From                   | To           | Trigger                                                  | Guard                                                            | Code                             |
| --- | ---------------------- | ------------ | -------------------------------------------------------- | ---------------------------------------------------------------- | -------------------------------- |
| H1  | Hidden                 | Synthesizing | `hud:synthesizing`                                       | The audible-run latch is false                                   | `hudStore.handleSynthesizing`    |
| H2  | Hidden or Synthesizing | Playing      | `hud:start`                                              | Latch is false                                                   | `hudStore.handleStart`           |
| H3  | Hidden or Synthesizing | Playing      | `hud:playback_start`                                     | None                                                             | `hudStore.handlePlaybackStart`   |
| H4  | Any                    | Playing      | `hud:caption`                                            | None. Sets the latch. Clears Synthesizing when `active` is true. | `hudStore.handleCaption`         |
| H5  | Playing                | Paused       | A frame with `paused: true`, or `playback-toggle-pause`  | None                                                             | `handleCaption`, `togglePause`   |
| H6  | Paused                 | Playing      | A frame with `paused: false`, or `playback-toggle-pause` | None                                                             | `handleCaption`, `togglePause`   |
| H7  | Any                    | Hidden       | `hud:stop`                                               | None. Clears the latch, caption, bars, and progress fields.      | `hudStore.handleStop`            |
| H8  | Hidden                 | Toast        | `hud:clipboard-copied`                                   | Not visible and not synthesizing                                 | `hudStore.handleClipboardCopied` |

> Inferred: the toast ends on a timer inside `clipboard-notification.svelte`. This page did not read that component.

## Audible-run latch

`audibleRun` in `hud-store.svelte.ts` starts false. The first `hud:caption` sets it (H4). `handleStop` clears it (H7). While it is true, `handleStart` and `handleSynthesizing` return at once. A queued reading that starts during an earlier run cannot take the HUD from the audible reading. The comment in `handleCaption` adds that a caption frame reveals a queued reading whose start was dropped.

## Caption clock

The playback store runs one timer per reading (`playback-store.svelte.ts`).

```mermaid
stateDiagram-v2
    [*] --> Stopped
    Stopped --> Running : audio element plays or first stream chunk
    Running --> Running : every 25 ms publishCaption
    Running --> Stopped : finish, stream failure, or stop
```

| ID  | From    | To      | Trigger                                                          | Guard                                                   | Code                                                                       |
| --- | ------- | ------- | ---------------------------------------------------------------- | ------------------------------------------------------- | -------------------------------------------------------------------------- |
| C1  | Stopped | Running | Batch audio element `onplay`, or the first accepted stream chunk | None                                                    | `playback-store.svelte.ts` `startCaptionClock`                             |
| C2  | Running | Running | Timer tick                                                       | Builds a frame. Skips when no source gives a position.  | `publishCaption`                                                           |
| C3  | Running | Stopped | Reading finishes, a stream owner fails, or Stop                  | Clears the timer, frames, stream captions, and progress | `stopCaptionClock` from `finishPlayback`, `_stopFailedOwner`, `handleStop` |

A pause does not stop the clock. Frames keep flowing with `paused: true`. The stop path sends one `{"active": false}` report to Rust.

## Caption snapshot

`RECENT_CAPTION` in `playback_signal.rs` holds the last report and its time.

| State | Meaning                                           | Code                           |
| ----- | ------------------------------------------------- | ------------------------------ |
| Empty | No report yet                                     | `current_caption` returns none |
| Fresh | Last report is younger than 4 s (`CAPTION_FRESH`) | `CaptionSnapshot::fresh`       |
| Stale | Last report is 4 s old or older                   | `current_caption` returns none |

`GET /status` returns the snapshot while fresh. Otherwise it returns `{"active":false}` (`control_server.rs` `status_body`). The 4 s window covers a hidden webview that throttles its timers.

## Implicit machines

Static reading at c42b01a. The sections above were marked verified at deb7653 and are not re-verified here. Full catalog: [implicit state machines](../implicit-state-machines.md).

### HUD anchor, subscriptions and timers

#### DT-11 HUD subscription ownership

Status: undocumented.
Initial state: Empty disposer list.
Transitions:

- Setup [Tauri] -> sequentially subscribed including caption and stop.
- Failure -> logs, potentially partial; cleanup -> drains list and marks destroyed; late completed setup -> checks destruction.
- Fresh mount -> gets new ownership.

Effects: Content states omit listener races.
Reset and error: Failure logs, potentially partial; cleanup drains list and marks destroyed.
Code: `src/lib/composables/use-hud-events.ts:14-35`; `src/lib/composables/use-hud-events.ts:86-116`; `src/lib/components/hud-overlay.svelte:81-95`; `src/lib/composables/use-hud-events.ts:44-48`; `src/lib/components/hud-overlay.svelte:27-27`.
Docs: `docs/features/captions-hud/states.md § HUD content`.

#### DT-14 Caption glide

Status: undocumented.
Initial state: No painted target.
Transitions:

- Paint [first or animation off] -> settle.
- New target [drawn rectangle] -> tween from drawn position; same element -> reposition; null -> hold.
- Missing geometry -> settles instead; clear/release -> cancel or remove presentation.

Effects: No visual retarget protocol in docs.
Reset and error: Missing geometry settles; clear/release cancels or removes presentation.
Code: `src/lib/utils/caption-glide.ts:39-103`; `src/lib/utils/caption-glide.ts:261-276`; `src/lib/utils/caption-glide.ts:34-34`; `src/lib/utils/caption-glide.ts:104-113`.
Docs: `docs/features/captions-hud/states.md § Caption clock`.

## Findings

- Webview stop does not park the window on Windows and macOS. Playback runs in the webview, so `hide_hud` does not run after a normal reading. The HUD content hides by opacity, and the click-through window stays where it last showed. The header of `hud.rs` says "hidden" means "parked off-screen". Linux differs: `hud:stop` hides the window (W7).
- The Rust audio player calls `hide_hud` on idle (W6 caller). > Inferred: the player does not play normal readings, so this caller matters only for file or history replays that use it.
- H3 has no latch guard, and `handlePlaybackStart` does not clear `caption`. > Inferred: stale caption text can show when a replay starts while a caption is held.
- Show functions send their `hud:*` events from a thread after a 50 ms sleep (`hud.rs`). `hide_hud` emits `hud:stop` at once. > Inferred: a stop that lands inside those 50 ms can lose to the late start event, and the HUD shows again.
- A reading that fails before its first audio frame emits `reading-failed`. > Inferred: nothing sends `hud:stop` on that path, so the HUD can stay in the "Processing..." state. See [flows](flows.md).
- `show_hud_playback` positions the window before it calls `show()`. The other show functions call `show()` first, because a comment in `show_hud` says a move on a hidden window does not stick on Linux. A comment in `show_hud_playback` says it re-shows the window at the position just applied. > Inferred: the two orders are not tested against each other on Linux.
- macOS has no park step and no stop listener. The HUD stays on screen after its first show. A code comment calls the HUD experimental there.

## Open questions

- Does Windows and macOS need a real hide after a webview stop? (owner: engineering)
- Does `handleStart` need its latch guard on `handlePlaybackStart` too? (owner: engineering)
- Does a failed reading need to emit `hud:stop`? (owner: engineering)

## See also

[Overview](README.md) · [Data](data.md) · [Flows](flows.md) · [Playback states](../playback/states.md) · [Glossary](../../glossary.md)
