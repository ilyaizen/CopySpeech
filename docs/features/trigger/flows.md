---
title: Trigger – flows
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

# Trigger flows

Six flows cover the trigger. None of them retries. A failed step logs an error, or it stops with no user message. The notes name each failure path.

## Double-copy to speech start

Windows, macOS, and Linux with `wl-paste` all reach this flow. The second copy starts the reading. The speak path itself lives in [text preparation](../text-preparation/README.md) and [playback](../playback/README.md).

```mermaid
sequenceDiagram
    autonumber
    actor U as User
    participant OS as OS clipboard
    participant L as Clipboard listener
    participant C as TriggerContext
    participant S as ClipboardState
    participant W as Web UI layout
    participant Q as speak_queued
    U->>OS: copy text, first time
    OS->>L: change event
    L->>OS: read text
    L->>C: handle_change(text)
    C->>W: emit clipboard-change (no listener in src)
    C->>S: on_change(text, window)
    S-->>C: false, arm the text
    C->>C: show HUD copy notice when HUD is on
    U->>OS: copy same text, second time
    OS->>L: change event
    L->>C: handle_change(text)
    C->>S: on_change(text, window)
    S-->>C: true, within window
    C->>C: sanitize if enabled, truncate to max_text_length
    C->>W: emit speak-request with text and trigger tag
    W->>Q: invoke speak_queued(text, trigger)
    Q->>Q: interrupt mode aborts current reading
    Q->>Q: paginate, synthesize, play
```

Notes:

- `clipboard-change` fires before the listening check (`clipboard/mod.rs:119` and `125`). Nothing in `src/` listens for it. > Inferred: the event is unused. See findings.
- The trigger tag is attached only when the text is 65536 UTF-16 units or fewer (`clipboard/mod.rs:204`, `browser_bridge.rs:MAX_TEXT_UNITS`).
- Interrupt mode runs only in `speak_queued_internal` (`commands/tts/synthesis.rs:2326-2328`).

## Double-copy failure paths

```mermaid
sequenceDiagram
    autonumber
    participant OS as OS clipboard
    participant L as Clipboard listener
    participant C as TriggerContext
    participant W as Web UI layout
    participant Q as speak_queued
    OS->>L: change event
    alt read fails or no text
        L->>OS: read text
        OS-->>L: None, busy or non-text
        L-->>L: change dropped, state unchanged
    else listening off
        L->>C: handle_change(text)
        C-->>C: return before state update
    else text ready
        L->>C: handle_change(text)
        C->>W: speak-request
        alt webview listener not registered yet
            W-->>C: event has no listener (not tested)
        else listener registered
            W->>Q: speak_queued(text, trigger)
            alt speak fails
                Q-->>W: Err
                Q->>Q: fail_trigger, log error, no UI message
            end
        end
    end
```

Notes:

- Non-text copies never reach the state machine. Only a text read reaches it (`clipboard/win32.rs:34-37`, `clipboard/macos.rs:77`).
- The `speak-request` listener registers after several awaits in startup (`src/routes/layout-startup.ts:35-70`). > Inferred: a copy during this window gets no reading. Not tested.
- A failed `speak_queued` ends the trigger in the browser companion (`commands/tts/synthesis.rs:2274-2276`). The user sees no message from the trigger code.
- Long text emits `text-truncated` (`clipboard/mod.rs:181`). The playback store shows one translated notice in the footer.

## Global hotkey press

```mermaid
sequenceDiagram
    autonumber
    actor U as User
    participant OS as OS shortcut handler
    participant H as Hotkey plugin handler
    participant CFG as AppConfig
    participant SN as speak_now_internal
    U->>OS: press shortcut
    OS->>H: Pressed event
    H->>CFG: effective_hotkey().enabled
    alt disabled or Experimental off
        H-->>H: return, no reading
    else enabled
        H->>SC: speak_clipboard(app, Hotkey)
        SC->>SN: speak_now(text None, trigger Hotkey)
        SN->>SN: read clipboard text
        alt clipboard has no text
            SN-->>SC: Err, No text in clipboard
            SC->>SC: log error, no UI message
        else text present
            SN->>SN: sanitize, queue gate, synthesize, play
        end
    end
```

Notes:

- The hotkey path skips the webview. `speak_clipboard` calls `speak_now` on the backend (`commands/tts/synthesis.rs:1182`). Double-copy goes through `speak_queued`. The two paths differ (see findings).
- The empty-clipboard error returns at `get_text_or_clipboard` before any event. The only trace is a log line (`synthesis.rs:55-59`, `1195-1196`).
- Retrigger mode does not run on this path. Only `speak_queued_internal` checks it (`synthesis.rs:2326`).

## Hotkey registration

Runs at startup (`main.rs:212`) and after `set_config` changes the effective hotkey (`commands/config.rs:371`).

```mermaid
sequenceDiagram
    autonumber
    participant M as Startup or set_config
    participant R as hotkey register
    participant GS as Global shortcut plugin
    participant E as HotkeyError
    participant UI as Settings page
    M->>R: register(app, effective hotkey)
    R->>GS: unregister_all
    alt hotkey disabled
        R->>E: record None
    else enabled, parse fails
        R->>E: record Unsupported hotkey error
    else enabled, Wayland session
        R->>E: record None (compositor binds the key)
    else enabled, OS refuses the key
        GS-->>R: error, taken by another app
        R->>E: record Failed to register shortcut
    else registered
        R->>GS: register(shortcut)
        R->>E: record None
    end
    opt Settings page loads or saves
        UI->>E: get_hotkey_error
        E-->>UI: error text or none
        UI->>UI: show error in the status line when one exists
    end
```

Notes:

- `set_config` logs a failed re-register and returns Ok (`commands/config.rs:371-373`). The Settings page does not reload after a save. It reads the error after the save (`settings-page.svelte:235`) and again on load (`settings-page.svelte:293`).
- No retry runs. The next register call is the only retry.
- `reset_config` does not call this flow (`commands/config.rs:17-81`). See [states](states.md).

## Tray menu

```mermaid
sequenceDiagram
    autonumber
    actor U as User
    participant T as Tray menu handler
    participant LS as set_listening
    participant TR as Tray icon and labels
    participant AB as do_abort_synthesis
    participant W as Main window
    U->>T: click Listening check item
    T->>LS: set_listening(not current)
    LS->>TR: store flag, refresh icon, apply labels
    U->>T: click Stop (enabled while busy)
    T->>AB: do_abort_synthesis
    U->>T: click Open, or left-click the icon on Windows and Linux (macOS opens the menu)
    T->>W: show window, emit open-play
    U->>T: click Quit
    T->>T: stop local engine daemon, exit app
```

Notes:

- Tray creation failure at startup opens the main window (`tray.rs:335-338`). `build` returns false, and `should_start_hidden` is false.
- `sync_visibility` returns an error when the tray is missing and visibility is on: "Tray is unavailable; restart CopySpeech to try again" (`tray.rs:396-405`).
- Clicking Stop does not change the listening flag.
- Showing the window emits `open-play`. The webview goes to the Play page (`/`) unless it is on `/onboarding` or the save bar shows unsaved edits (`src/routes/layout-startup.ts`).
- The tray menu item text follows the saved locale. Unknown locales fall back to English (`tray_labels.rs:labels_for`).

## Linux clipboard watch

Covers the Wayland listener. Windows and macOS use their own event or poll loops.

```mermaid
sequenceDiagram
    autonumber
    participant APP as Listener thread
    participant WP as wl-paste --watch echo
    participant CB as Wayland clipboard
    participant C as TriggerContext
    APP->>WP: spawn, stdout piped
    alt spawn fails, wl-paste missing
        APP->>APP: log warning, start 1 s poll
        loop every 1 s
            APP->>CB: read text
            alt text differs from last seen
                APP->>C: handle_change(text)
            end
        end
    else spawned
        loop each copy
            WP-->>APP: one line on stdout
            APP->>CB: read text
            APP->>C: handle_change(text)
        end
        WP-->>APP: EOF or read error
        APP->>APP: log error, thread returns
        Note over APP: No restart and no poll fallback
    end
```

Notes:

- The poll fallback cannot see the same text twice in a row (`clipboard/wayland.rs:run_poll_fallback`).
- The watch loop coalesces events that arrive together. One read covers them (`wayland.rs:124-134`).
- After EOF, listening stays On in the UI (`states.md`).

## Findings

- The `clipboard-change` event has no listener in `src/` or in the tests. It sends the full clipboard text to the webview on every copy, before the listening check (`clipboard/mod.rs:119`, `125`). The event looks dead.
- The hotkey and tray path skips `speak_queued`. Double-copy and hotkey therefore differ on three points: retrigger mode, `max_text_length` (applied only in `clipboard/mod.rs:170-187`), and the webview fragment path. > Inferred: intent unknown. See README open questions.
- Settings builds the Wayland binding line from `get_hotkey_binding_target` and the shortcut in the form (`src/lib/utils/hotkey-binding.ts`). Each file target unbinds the key before it binds it (`o.rebind`, `hl.unbind`, `unbind =`), so the new bind replaces the key's current action. Omarchy binds Win+Shift+A to ChatGPT by default. With a plain bind, both binds stayed; with the rebind, one did (checked with the real `helpers.lua` and a bind registry stub). A key with no plain Hyprland name (for example "!" from an old saved value) gets no file line, only a sentence asking for a letter, number or function key. The desktop command does not depend on the key. The command pipes `wl-paste -n` through `jq -Rs '{text: .}'` into `POST http://127.0.0.1:43117/speak` as JSON. Checked in a private sway session with a local listener: the `sh -c`, Lua and hyprlang forms each posted the clipboard text exactly. Not checked: a key press firing the binding in a running Hyprland session.
- `wayland.rs:24` says the default window is 800 ms. The default is 1500 ms (`config/mod.rs:218`). Stale comment.
- The mock config on the Play page uses 800 ms for the window (`src/lib/components/play-page.svelte:29-31`). `loadConfig` uses it outside Tauri and when `get_config` fails (`play-page.svelte:loadConfig`). It is not a default.

## See also

[States](states.md) · [Data](data.md) · [README](README.md)
