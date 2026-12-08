---
title: Trigger – README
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
verified: deb7653
status: current
---

# Trigger

The trigger starts speech from the desktop. Three inputs start a reading: a double-copy of clipboard text, a global hotkey, and the tray menu. The trigger code reads the clipboard or the key press. It then hands one reading to the speech path. Text cleanup, synthesis, and playback belong to other features.

## Use cases

- Copy the same text twice within the double-copy window to hear it (`src-tauri/src/clipboard/mod.rs:TriggerContext::handle_change`).
- Press the global hotkey to speak the clipboard. The app does not register it on Wayland (`src-tauri/src/hotkey.rs:try_register`).
- Choose "Speak clipboard" in the tray menu (`src-tauri/src/tray.rs:build`, item `speak`).
- Turn listening on or off from the tray, Quick settings, or Settings (`src-tauri/src/tray.rs:set_listening`).
- See a short notice after the first copy when the HUD is on (`src-tauri/src/hud.rs:show_hud_clipboard_copied`).

## Who uses it

- Desktop user: the only direct actor. Copies text, presses the hotkey, or clicks the tray.
- Browser companion: receives a trigger tag with each double-copy and hotkey reading, so it can match the page selection (`src-tauri/src/clipboard/mod.rs:204`, `src-tauri/src/commands/tts/synthesis.rs:speak_now_internal`). Tray readings carry no tag (`src-tauri/src/tray.rs:327`).
- Web UI: receives `speak-request` and calls `speak_queued` (`src/routes/layout-startup.ts`). Settings and Quick settings write the trigger fields.
- Control server: not a trigger source. Its `POST /speak` route is covered in [external control](../external-control/README.md). The Wayland hotkey hint points users at it (see [flows](flows.md)).

## Components (C4 level 3)

```mermaid
flowchart LR
    subgraph osside["Operating system"]
        clip["Clipboard change<br/>Win32, NSPasteboard, wl-paste"]
        keys["Global shortcut press"]
    end
    subgraph core["Rust core"]
        listener["Clipboard listener<br/>clipboard/*.rs"]
        ctx["TriggerContext<br/>handle_change"]
        machine["ClipboardState<br/>double-copy decision"]
        flag["Listening flag<br/>AtomicBool"]
        hotkey["Hotkey handler and register<br/>hotkey.rs"]
        tray["Tray menu<br/>tray.rs, tray_labels.rs"]
        speakclip["speak_clipboard<br/>synthesis.rs"]
        speaknow["speak_now_internal<br/>synthesis.rs"]
        queued["speak_queued<br/>synthesis.rs"]
        hud["HUD copy notice<br/>hud.rs"]
        cfg[("Config<br/>trigger and hotkey")]
    end
    subgraph web["Web UI"]
        layout["speak-request listener<br/>layout-startup.ts"]
        settings["Settings and Quick settings<br/>listening-store.svelte.ts"]
    end
    clip --> listener --> ctx
    ctx --> machine
    ctx --> flag
    ctx --> cfg
    ctx -->|"single copy"| hud
    ctx -->|"speak-request"| layout
    layout -->|"invoke"| queued
    keys --> hotkey --> speakclip
    hotkey --> cfg
    tray -->|"speak"| speakclip
    tray -->|"toggle"| flag
    speakclip --> speaknow
    settings -->|"set_config, set_listening"| cfg
    settings -->|"set_listening"| flag
```

| Component              | Responsibility                                                                                 | Code                                                                                                                                                                       |
| ---------------------- | ---------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Clipboard listener     | Detects copies and reads the text, one transport per platform                                  | `src-tauri/src/clipboard/win32.rs:clipboard_wndproc`, `macos.rs:run_clipboard_listener`, `wayland.rs:run_clipboard_listener`                                               |
| TriggerContext         | Emits the change event, checks listening, decides, sanitizes, truncates, emits `speak-request` | `src-tauri/src/clipboard/mod.rs:TriggerContext::handle_change`                                                                                                             |
| ClipboardState         | Double-copy decision with a 50 ms debounce and the window check                                | `src-tauri/src/clipboard/mod.rs:ClipboardState::on_change_at`                                                                                                              |
| Listening flag         | Runtime on or off switch that the listener reads                                               | `src-tauri/src/main.rs:150`, `commands/config.rs:set_listening`, `tray.rs:set_listening`                                                                                   |
| Hotkey handler         | Checks that the hotkey is enabled, then starts a clipboard reading                             | `src-tauri/src/hotkey.rs:plugin`                                                                                                                                           |
| Hotkey register        | Parses the shortcut, registers it, records the error, skips Wayland                            | `src-tauri/src/hotkey.rs:register`, `try_register`, `parse_hotkey`                                                                                                         |
| Tray menu              | Builds the menu and routes clicks                                                              | `src-tauri/src/tray.rs:build`, `src-tauri/src/tray_labels.rs:labels_for`                                                                                                   |
| Tray icon              | Picks the icon from synthesis, playback, pause, and listening                                  | `src-tauri/src/tray.rs:icon_state`, `refresh`                                                                                                                              |
| speak_clipboard        | Starts a reading from the tray or hotkey on the backend                                        | `src-tauri/src/commands/tts/synthesis.rs:speak_clipboard`                                                                                                                  |
| speak-request listener | Forwards double-copy text to `speak_queued`                                                    | `src/routes/layout-startup.ts`                                                                                                                                             |
| Trigger settings       | Edit the listen switch, the window, and the hotkey                                             | `src/lib/components/settings-page.svelte`, `settings/hotkey-settings.svelte`, `hotkey-capture.svelte`, `quick-settings.svelte`, `src/lib/stores/listening-store.svelte.ts` |
| HUD copy notice        | Shows that the first copy is waiting for a second                                              | `src-tauri/src/hud.rs:show_hud_clipboard_copied`                                                                                                                           |

## Platform behavior

| Platform                         | How copies arrive                          | Identical re-copy counts               | Code                                                      |
| -------------------------------- | ------------------------------------------ | -------------------------------------- | --------------------------------------------------------- |
| Windows                          | `WM_CLIPBOARDUPDATE` event                 | Yes                                    | `src-tauri/src/clipboard/win32.rs`                        |
| macOS                            | `changeCount` checked every 250 ms         | Yes                                    | `src-tauri/src/clipboard/macos.rs:POLL_INTERVAL_MS`       |
| Linux, Wayland, `wl-paste` found | `wl-paste --watch echo`, one line per copy | Yes                                    | `src-tauri/src/clipboard/wayland.rs:spawn_watch_listener` |
| Linux, `wl-paste` not found      | Clipboard read every 1000 ms               | No. The poll skips text it already saw | `src-tauri/src/clipboard/wayland.rs:run_poll_fallback`    |

> Inferred: The hotkey plugin path runs on Windows, macOS, and Linux sessions without `WAYLAND_DISPLAY`. Not tested in this pass.

## External dependencies

- Operating system clipboard: Win32 user32 calls, AppKit `NSPasteboard`, and the Wayland data-control protocol through the `wl-clipboard-rs` crate (`src-tauri/src/clipboard/`).
- `wl-paste` program from the wl-clipboard package, found through `PATH` (`src-tauri/src/clipboard/wayland.rs:spawn_watch_listener`). The [local setup](../../operations/local-setup.md) page does not mention it.
- Global shortcut plugin, `tauri-plugin-global-shortcut` (`src-tauri/src/hotkey.rs`).
- Tauri tray and menu APIs. Tray labels come from the locale catalogs compiled into the binary (`src-tauri/src/tray_labels.rs:CATALOGS`).
- Tauri events: `clipboard-change`, `speak-request`, `text-truncated`, `hud:clipboard-copied`.

## Depends on and used by

- Uses: [text preparation](../text-preparation/README.md) for cleanup and splitting in the speak path. [Playback](../playback/README.md) for audio and the retrigger mode. [Captions and HUD](../captions-hud/README.md) for the copy notice. [Browser companion](../browser-companion/README.md) for trigger tags. [Settings and profiles](../settings-profiles/README.md) for saved config and the Settings page.
- Used by: the desktop user. The [browser companion](../browser-companion/README.md) reads trigger tags. The [external control](../external-control/README.md) server does not call the trigger code.

## See also

[Data](data.md) · [States](states.md) · [Flows](flows.md) · [Glossary](../../glossary.md) · [Configuration](../../operations/config.md) · [Containers](../../architecture/c4-containers.md)

No ADR covers this feature yet.

## Open questions

- Should Settings and the tray toggle share one stored value? Today the tray and Quick settings change only the runtime flag. (owner: TBD)
- Should tray and hotkey readings use the Interrupt retrigger mode? Today only the double-copy path applies it. (owner: TBD)
- Should `max_text_length` apply to hotkey and tray readings? Today only the double-copy path truncates. (owner: TBD)
- Should a Wayland hotkey show a notice in Settings? Today the app shows nothing. (owner: TBD)
- Which Linux sessions must support the double-copy trigger? The Wayland watcher needs a Wayland display. X11-only sessions are untested.
  > Inferred: The watcher finds no clipboard on X11-only sessions. Not tested. (owner: TBD)
- Should `wl-clipboard` appear in the local setup page? (owner: TBD)
