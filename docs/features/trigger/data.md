---
title: Trigger – data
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

# Trigger data

Config fields and runtime values that the trigger owns. Defaults and limits come from the code. Where the config file lives is covered in [configuration](../../operations/config.md).

## Entities

```mermaid
erDiagram
    APP_CONFIG ||--|| TRIGGER_CONFIG : "trigger section"
    APP_CONFIG ||--|| HOTKEY_CONFIG : "hotkey section"
    APP_CONFIG ||--|| GENERAL_CONFIG : "general section"
    TRIGGER_CONFIG {
        bool listen_enabled
        u64 double_copy_window_ms
        u64 max_text_length
    }
    HOTKEY_CONFIG {
        bool enabled
        string shortcut
    }
    GENERAL_CONFIG {
        bool show_tray_icon
        bool start_minimized
        string close_behavior
    }
```

`src-tauri/src/config/mod.rs:AppConfig`, `trigger` at line 175, `hotkey` at line 188, `general` at line 174.

## Data dictionary

| Field                           | Type   | Meaning                                                                                                   | Valid values                                                                                                                       | Units                          | Default (code)                                       | Written by                                                                                                                                         |
| ------------------------------- | ------ | --------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------- | ------------------------------ | ---------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| `trigger.listen_enabled`        | bool   | Listening state at startup. Runtime changes do not update this field.                                     | `true`, `false`                                                                                                                    | –                              | `true` (`config/trigger.rs:16`, `config/mod.rs:217`) | Settings switch through `set_config` (`settings-page.svelte:319`). `reset_config` replaces it with the default (`commands/config.rs:17`).          |
| `trigger.double_copy_window_ms` | u64    | Largest gap between two equal copies that counts as a double-copy. Read on every clipboard change.        | Settings clamps the input to 100 or more. `set_config` rejects values below 100 (`config/trigger.rs:28`). No maximum in code.      | milliseconds                   | `1500` (`config/mod.rs:218`)                         | Settings number input (`settings-page.svelte:330-338`). An empty input becomes 1500.                                                               |
| `trigger.max_text_length`       | u64    | Longest double-copy reading in characters. Longer text is cut at a word boundary.                         | `set_config` rejects values below 100 (`config/trigger.rs:35`). No maximum in code.                                                | characters (`chars().count()`) | `100000` (`config/mod.rs:219`)                       | No Settings control found under `src/`. Set by file edit or config import. Used only in `clipboard/mod.rs:134-187`.                                |
| `hotkey.enabled`                | bool   | Registers the shortcut. Effective only when `general.experimental_enabled` is true (`config/mod.rs:250`). | `true`, `false`                                                                                                                    | –                              | `false` (`config/hotkey.rs:14`)                      | Hotkey switch (`settings/hotkey-settings.svelte`). Quick settings switch (`quick-settings.svelte:111`). `set_config`. `reset_config` sets `false`. |
| `hotkey.shortcut`               | string | Shortcut text, for example `Win+Shift+A`.                                                                 | One or more `+`-joined keys. At least one of Ctrl, Alt, Shift, or Win (`config/hotkey.rs:21`). Parsed by `hotkey.rs:parse_hotkey`. | –                              | `Win+Shift+A` (`config/hotkey.rs:15`)                | Shortcut capture (`hotkey-capture.svelte`, `handleKeyDown`). An empty value passes validation only while disabled.                                 |
| `general.show_tray_icon`        | bool   | Shows the tray icon. Off shows the main window instead.                                                   | `true`, `false`                                                                                                                    | –                              | `true` (`config/general.rs:80`)                      | General settings switch (`settings/general-settings.svelte:33`).                                                                                   |
| `general.start_minimized`       | bool   | Starts hidden in the tray when a config exists and a tray exists (`tray.rs:should_start_hidden`).         | `true`, `false`                                                                                                                    | –                              | `true` (`config/mod.rs:204`)                         | General settings switch (`settings/general-settings.svelte:45`).                                                                                   |
| `general.close_behavior`        | enum   | Close button hides the window to the tray, or exits.                                                      | `minimize-to-tray`, `exit` (kebab-case, `config/general.rs:6`)                                                                     | –                              | `minimize-to-tray` (`config/general.rs:12`)          | General settings (`settings/general-settings.svelte:57`). Read by `tray.rs:close_main_window`.                                                     |

## Runtime state (not saved)

| Value               | Type                          | Meaning                                                                                       | Set by                                                                                                                                                                                                                                                       |
| ------------------- | ----------------------------- | --------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Listening flag      | `Arc<AtomicBool>`             | Whether the listener acts on changes                                                          | Startup from `trigger.listen_enabled` (`main.rs:150`). Also `set_listening` (`commands/config.rs:447`), the tray toggle (`tray.rs:323`), `set_config` when the saved value changes (`commands/config.rs:354`), and `reset_config` (`commands/config.rs:56`). |
| Double-copy memory  | `last_text`, `last_copy_time` | The armed text and the time of the last accepted event. Keeps the full copied text in memory. | `ClipboardState::on_change_at` (`clipboard/mod.rs:252`). One instance per listener.                                                                                                                                                                          |
| Wayland poll memory | `last_seen`                   | Last text forwarded by the poll fallback                                                      | `clipboard/wayland.rs:run_poll_fallback`                                                                                                                                                                                                                     |
| Hotkey error        | `Option<String>`              | Last registration error, or none                                                              | `hotkey.rs:register`. Read by `get_hotkey_error` (`commands/config.rs:222`).                                                                                                                                                                                 |

> Inferred: `reset_config` sets the flag from the default, but it does not register or unregister the hotkey. See [states](states.md).

## Retention

- Config fields: until the user changes or resets them. Written by `config::save`.
- Runtime values: in memory until the app exits.
- Clipboard text: the trigger code does not write it to disk. `clipboard/*.rs` has no file writes. Speech history belongs to [history and cache](../history-cache/README.md).

## Money rules

Not applicable.

## Open questions

- Should `load_or_default_from` clamp or reject trigger values below 100? Load does not call `validate`, so a hand-edited value stays as written (`config/mod.rs:370`). (owner: TBD)
- Should `trigger.max_text_length` have a Settings control? Today it has none. (owner: TBD)
- The Settings copy says "100-5000ms" (`src/lib/locales/en.json:159`). Code sets only the minimum. Is 5000 ms the intended maximum? (owner: TBD)
- Should `trigger.double_copy_window_ms` be optional in the file? `TriggerConfig` has no serde default for it (`config/trigger.rs:11`). (owner: TBD)
  > Inferred: A file without this key fails to parse. Load then uses defaults for the whole config (`config/mod.rs:375`). Not tested.
