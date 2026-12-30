---
title: Trigger – states
owner: TBD
sources:
  - src-tauri/src/clipboard/**
  - src-tauri/src/config/mod.rs
  - src-tauri/src/config/general.rs
  - src-tauri/src/config/trigger.rs
  - src-tauri/src/config/hotkey.rs
  - src-tauri/src/hotkey.rs
  - src-tauri/src/tray.rs
  - src-tauri/src/tray_labels.rs
  - src-tauri/src/commands/config.rs
  - src-tauri/src/commands/tts/synthesis.rs
  - src-tauri/src/hud.rs
  - src-tauri/src/main.rs
  - src/lib/components/settings-page.svelte
  - src/lib/components/settings/general-settings.svelte
  - src/lib/components/settings/hotkey-settings.svelte
  - src/lib/components/hotkey-capture.svelte
  - src/lib/components/quick-settings.svelte
  - src/lib/stores/listening-store.svelte.ts
  - src/routes/layout-startup.ts
  - src-tauri/src/audio_route.rs
  - src-tauri/src/bluetooth.rs
  - src-tauri/src/child_guard.rs
  - src-tauri/src/clipboard/macos.rs
  - src-tauri/src/clipboard/mod.rs
  - src-tauri/src/clipboard/wayland.rs
  - src-tauri/src/clipboard/win32.rs
  - src-tauri/src/commands/history.rs
  - src-tauri/src/commands/onboarding.rs
verified: deb7653
status: current
---

# Trigger states

The trigger has no status enum. It has four implicit lifecycles, derived from code: the double-copy memory, the listening flag, the hotkey registration, and the Linux clipboard transport. Windows and macOS listeners have no separate state. Their failure ends the thread (see the transport table).

## Double-copy memory

Derived from `ClipboardState` fields `last_text` and `last_copy_time` (`src-tauri/src/clipboard/mod.rs:ClipboardState`). "Armed" means `last_text` holds text. Code has no "expired" state. A copy after the window re-arms, so the old arm lapses only on the next event.

```mermaid
stateDiagram-v2
    [*] --> Unarmed
    Unarmed --> Armed: copy, 50 ms or more since last event
    Armed --> Triggered: same text, within window
    Armed --> Armed: different text, or same text after window
    Triggered --> Unarmed: trigger consumed, text cleared
    Unarmed --> Unarmed: copy within 50 ms, ignored
    Armed --> Armed: copy within 50 ms, ignored
```

| From             | To        | Trigger                                     | Guard                                                                     | Code                                                                                                                                  |
| ---------------- | --------- | ------------------------------------------- | ------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| Unarmed          | Armed     | Clipboard change with text                  | Listening on. 50 ms or more since last accepted event                     | `clipboard/mod.rs:on_change_at` (arm branch, line 285)                                                                                |
| Armed            | Triggered | Clipboard change with the same text         | 50 ms or more since last event. Less than the window since the armed copy | `clipboard/mod.rs:on_change_at` (match, lines 266-278)                                                                                |
| Armed            | Armed     | Clipboard change with different text        | 50 ms or more since last event                                            | `clipboard/mod.rs:on_change_at` (line 285)                                                                                            |
| Armed            | Armed     | Same text after the window                  | Window elapsed. Falls through to the arm branch                           | `clipboard/mod.rs:on_change_at` (line 285)                                                                                            |
| Triggered        | Unarmed   | Same call, after the match                  | None                                                                      | `clipboard/mod.rs:on_change_at` (lines 280-282). `last_copy_time` keeps the trigger time, so the 50 ms debounce covers the next copy. |
| Unarmed or Armed | same      | Clipboard change within 50 ms of last event | None. Returns before any write                                            | `clipboard/mod.rs:on_change_at` (lines 257-262)                                                                                       |
| Any              | same      | Clipboard change while listening is off     | Listening flag false                                                      | `clipboard/mod.rs:TriggerContext::handle_change` (lines 125-131). Returns before `on_change`, so state does not change.               |

Side effects of Triggered: `clipboard/mod.rs:handle_change` truncates the text (lines 170-187), then emits `speak-request` (line 213). Each single copy in Armed calls `hud.rs:show_hud_clipboard_copied` (line 228) when the HUD is on.

### Findings

- Listening off freezes the armed text. A copy before switch-off can pair with a copy after switch-on, if both fall inside the window (`clipboard/mod.rs:125-131`). > Inferred: intent unknown. See README open questions.
- Code and comment disagree on identical copies after a non-text copy. `wayland.rs:158-160` says the copy "counts as a fresh first copy". `last_text` is not reset on a non-text event, so the same text within the window still triggers (`clipboard/mod.rs:266`).
- A hand-edited window below 100 ms loads without a check (`config/mod.rs:370`, no `validate` call). A window of 0 never triggers, because `elapsed < 0` is never true (`clipboard/mod.rs:266-278`).

## Listening flag

One `Arc<AtomicBool>` read by every clipboard listener (`src-tauri/src/main.rs:150`). It differs from the saved `trigger.listen_enabled`.

```mermaid
stateDiagram-v2
    [*] --> ListenOn: startup, saved value true
    [*] --> ListenOff: startup, saved value false
    state "Listening on" as ListenOn
    state "Listening off" as ListenOff
    ListenOn --> ListenOff: tray toggle or Quick settings switch
    ListenOff --> ListenOn: tray toggle or Quick settings switch
    ListenOn --> ListenOff: Settings save, saved value changed
    ListenOff --> ListenOn: Settings save, saved value changed
    ListenOff --> ListenOn: reset_config, default true
```

| From                  | To                    | Trigger                                        | Guard                                  | Code                                                                                        |
| --------------------- | --------------------- | ---------------------------------------------- | -------------------------------------- | ------------------------------------------------------------------------------------------- |
| (start)               | ListenOn or ListenOff | App setup                                      | Saved `trigger.listen_enabled`         | `main.rs:150`                                                                               |
| ListenOn or ListenOff | Flipped               | Tray Listening item                            | None. Does not write config            | `tray.rs:295-298`, `tray.rs:set_listening` (line 241)                                       |
| ListenOn or ListenOff | Flipped               | Quick settings switch, via the listening store | None. Does not write config            | `listening-store.svelte.ts:30-38` (`toggle`), `commands/config.rs:set_listening` (line 447) |
| ListenOn or ListenOff | New value             | `set_config`                                   | Saved value differs from the new value | `commands/config.rs:292`, `354`                                                             |
| ListenOff             | ListenOn              | `reset_config`                                 | None. Sets the default                 | `commands/config.rs:56`                                                                     |

### Findings

- Runtime and saved values can disagree. The tray and Quick settings change only the flag (`commands/config.rs:447`, `tray.rs:241`). The Settings switch shows the saved value (`settings-page.svelte:320`). A later Settings save compares with the saved value, so the flag stays as it was. Result: the Settings switch can show On while listening is Off. > Inferred: intent unknown. See README open questions.
- The configuration doc says the Play page writes `trigger.listen_enabled` (`docs/operations/config.md:117`). No Play page code writes it. Play page autosave sends the whole config, but it does not change this field. Stale claim, reported for [configuration](../../operations/config.md).

## Hotkey registration

`hotkey::register` runs at startup (`main.rs:212`) and after `set_config` changes the effective hotkey (`commands/config.rs:371`). Every call first runs `unregister_all` (`hotkey.rs:61`).

```mermaid
stateDiagram-v2
    [*] --> Off
    state "Registering" as Registering
    state "Registered" as Registered
    state "Failed" as Failed
    state "Wayland skipped" as WaylandSkipped
    Off --> Registering: register call, enabled
    Registering --> Registered: plugin accepts the shortcut
    Registering --> Failed: parse error or taken by another app
    Registering --> WaylandSkipped: WAYLAND_DISPLAY set on Linux
    Registered --> Off: register call, disabled
    Failed --> Off: register call, disabled
    WaylandSkipped --> Off: register call, disabled
    Failed --> Registering: register call, enabled
    Registered --> Registering: register call, enabled
```

| From        | To                  | Trigger                                           | Guard                                                | Code                                                                            |
| ----------- | ------------------- | ------------------------------------------------- | ---------------------------------------------------- | ------------------------------------------------------------------------------- |
| Off         | Registering         | `register` call                                   | `enabled` after `effective_hotkey` (Experimental on) | `hotkey.rs:try_register` (line 53); `config/mod.rs:effective_hotkey` (line 250) |
| Registering | Registered          | Plugin accepts the shortcut                       | None                                                 | `hotkey.rs:86` (`register`)                                                     |
| Registering | Failed              | Parse error, or the OS refuses the key            | Shortcut text not parseable, or another app holds it | `hotkey.rs:parse_hotkey` (line 102); `hotkey.rs:86-90`                          |
| Registering | WaylandSkipped      | Register call on Linux with `WAYLAND_DISPLAY` set | Environment variable present                         | `hotkey.rs:76-84`                                                               |
| Any         | Off                 | Register call with the hotkey disabled            | `enabled` false                                      | `hotkey.rs:try_register` (unregister, then return Ok)                           |
| Any         | Registration result | Every register call                               | None                                                 | `hotkey.rs:register` (line 43) records the error in `HotkeyError`               |

A press reaches the speech path only when `effective_hotkey().enabled` is true at press time (`hotkey.rs:32`). That check runs on every press, so a stale registration cannot speak while disabled.

### Findings

- `reset_config` does not call the hotkey code. The shortcut stays registered with the OS until restart (`commands/config.rs:17-81`). The press handler still ignores presses (`hotkey.rs:32`). > Inferred: the OS keeps the key combination reserved. Not tested.
- Wayland skip returns Ok, so no error is recorded (`hotkey.rs:76-84`, `hotkey.rs:register`). Settings shows no toast (`settings-page.svelte:243-248`). The hotkey shows as enabled and never fires from the app. The skip log tells the user to bind the key in the compositor.
- A shortcut that the OS refuses is recorded as an error. Settings shows it once on load (`settings-page.svelte:243-248`). No retry runs until the next register call.
- Capture accepts any key that is not a modifier (`hotkey-capture.svelte`, `handleKeyDown`). The parser rejects names it does not map (`hotkey.rs:parse_hotkey`). Then `set_config` fails with "Validation failed" (`commands/config.rs:240-243`). > Inferred: some keys fail this way. Not tested.
- Quick settings shows the hotkey switch only while the hotkey is enabled (`quick-settings.svelte:104`). A user can turn it off there but cannot turn it on. > Inferred: intent unknown.
- The Settings page has an error branch for `errors.hotkey` (`settings/hotkey-settings.svelte:42`). No code sets `errors.hotkey`. The branch is dead code.

## Linux clipboard transport

Chosen once at listener start (`clipboard/wayland.rs:run_clipboard_listener`). Windows and macOS have no equivalent lifecycle. They run one loop. The table below lists their failure path.

```mermaid
stateDiagram-v2
    [*] --> Starting
    state "Watching with wl-paste" as WatchActive
    state "Polling every 1 s" as PollFallback
    state "Watch ended" as WatchEnded
    Starting --> WatchActive: wl-paste spawned
    Starting --> PollFallback: spawn fails
    WatchActive --> WatchEnded: pipe EOF or read error
    WatchEnded --> [*]: thread returns, no restart
    PollFallback --> PollFallback: read every 1 s
```

| From        | To           | Trigger                        | Guard                            | Code                                                                                  |
| ----------- | ------------ | ------------------------------ | -------------------------------- | ------------------------------------------------------------------------------------- |
| Starting    | WatchActive  | `wl-paste --watch echo` spawns | Program found on `PATH`          | `wayland.rs:spawn_watch_listener` (line 92)                                           |
| Starting    | PollFallback | Spawn fails                    | Program missing                  | `wayland.rs:run_clipboard_listener` (line 84), `run_poll_fallback` (line 145)         |
| WatchActive | WatchEnded   | Pipe EOF or read error         | None                             | `wayland.rs:124-127`                                                                  |
| WatchEnded  | (exit)       | Listener returns               | None. No fallback and no restart | `wayland.rs:126-127`. `run_clipboard_listener` returns without polling (lines 80-82). |

Windows and macOS failure paths:

- Windows: class, window, or `AddClipboardFormatListener` fails. The thread logs an error and returns (`clipboard/win32.rs:236-239`). No retry. The flag still reads On.
- Windows: `OpenClipboard` fails. The read returns None and the change is dropped with a debug log (`win32.rs:34-37`).
- macOS: the poll never stops. A non-text copy moves `changeCount`, but nothing reaches the state machine (`clipboard/macos.rs:70-77`).

### Findings

- After `wl-paste` exits, no fallback runs and no restart happens (`wayland.rs:124-127`). The flag still reads On. The log says "events stop until app restart" (`wayland.rs:126`). > Inferred: the stop is known and logged, but no user signal exists. Intent unknown.
- The success log "event listener active" runs after the watch loop ends, so it prints at exit (`wayland.rs:80-82`). The log text is misleading.

## Implicit machines

Static reading at c42b01a. The sections above were marked verified at deb7653 and are not re-verified here. Full catalog: [implicit state machines](../implicit-state-machines.md).

### Copy detection and clipboard listeners

#### IN-06 Application write feedback

Status: undocumented.
Initial state: OS contents arbitrary.
Transitions:

- History/onboarding write [platform accepts] -> clipboard replaced.
- Subsequent observed text -> ordinary trigger input, no origin exclusion.
- Windows -> empties before setting; macOS -> clears before setting; so later failure need not restore old content; Linux -> copy maps errors.
- Next write -> replaces.

Effects: Feedback is conditional on OS delivery, not a guaranteed pair.
Reset and error: Later failure need not restore old content; Linux copy maps errors.
Code: `src-tauri/src/commands/history.rs:300-310`; `src-tauri/src/commands/onboarding.rs:207-227`; `src-tauri/src/clipboard/mod.rs:61-91`; `src-tauri/src/clipboard/win32.rs:84-130`; `src-tauri/src/clipboard/macos.rs:40-50`; `src-tauri/src/clipboard/wayland.rs:59-65`; `src-tauri/src/clipboard/mod.rs:101-147`.
Docs: `docs/features/trigger/README.md:32-44`; `docs/features/trigger/flows.md:83-90` (the cited docs describe external input, not application write-back).

### Listening, shortcuts and tray

#### IN-08 Listening replica convergence

Status: undocumented.
Initial state: True, no error, loading false.
Transitions:

- Imports ready or config-changed -> fetch runtime bit.
- Toggle [IPC ready] -> invert local snapshot, commit and clear error on success; failure -> retains bit and records error.
- Without IPC -> mutate locally; import failure -> swallowed; fetch failure -> logs only.
- Tray toggle and native reset -> do not themselves emit this sync event.

Effects: Loading never enters true; overlapping replies are unsequenced.
Reset and error: Failure retains bit and records error; stale view possible until refresh; docs distinguish saved/runtime, not replica.
Code: `src/lib/stores/listening-store.svelte.ts:13-95`; `src/lib/components/quick-settings.svelte:78-98`; `src-tauri/src/tray.rs:308-316`; `src-tauri/src/tray.rs:359-365`; `src-tauri/src/commands/config.rs:54-80`; `src-tauri/src/commands/config.rs:402-410`; `src-tauri/src/commands/config.rs:447-461`.
Docs: `docs/features/trigger/states.md § Listening flag; § Findings`; `docs/operations/config.md:117-119` (operations now names Settings).

#### IN-13 Menu check projection

Status: undocumented.
Initial state: Built from runtime flag and locale.
Transitions:

- Toggle [native] -> store inverse then refresh and apply labels.
- Save/reset -> reapply saved locale plus runtime check.
- Sequential fallible setters -> can stop before check or after partial update; caller logs without reverting flag; next apply can repair.

Effects: Partial projection is possible; docs omit it.
Reset and error: Caller logs without reverting flag; next apply can repair.
Code: `src-tauri/src/tray.rs:328-341`; `src-tauri/src/tray.rs:308-316`; `src-tauri/src/tray_labels.rs:75-93`; `src-tauri/src/commands/config.rs:54-60`; `src-tauri/src/commands/config.rs:402-409`.
Docs: `docs/features/trigger/flows.md:197-200`; `docs/features/trigger/flows.md:214-214`.

### Helper lifetime

#### DT-07 Helper parent lifetime

Status: undocumented.
Initial state: Unarmed Linux command.
Transitions:

- Spawn [pre_exec prctl succeeds] -> armed wl-paste, pactl or paplay.
- Spawning thread death -> kernel sends SIGTERM, not guaranteed reap.
- prctl error -> fails spawn; new child -> needs fresh guard.
- paplay -> also kills on drop.

Effects: Thread lifetime is the guard; transport descriptions omit it.
Reset and error: prctl error fails spawn; new child needs fresh guard.
Code: `src-tauri/src/child_guard.rs:1-26`; `src-tauri/src/clipboard/wayland.rs:94-110`; `src-tauri/src/audio_route.rs:74-113`; `src-tauri/src/bluetooth.rs:60-80`.
Docs: `docs/features/trigger/states.md § Linux clipboard transport`; `docs/features/playback/data.md:95-97`.

## See also

[Flows](flows.md) · [Data](data.md) · [README](README.md)
