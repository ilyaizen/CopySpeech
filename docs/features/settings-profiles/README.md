---
title: Settings and profiles – overview
owner: TBD
sources:
  - src-tauri/src/config/**
  - src-tauri/src/commands/config.rs
  - src-tauri/src/commands/tts/profiles.rs
  - src/routes/settings/**
  - src/routes/voices/**
  - src/lib/components/settings-page.svelte
  - src/lib/components/settings/**
  - src/lib/components/engine/profile-manager.svelte
  - src/lib/components/engine/profile-export-dialog.svelte
  - src/lib/components/engine/profile-validation.ts
  - src/lib/components/layout/app-footer.svelte
verified: deb7653
status: current
---

# Settings and profiles

Settings and profiles hold every user choice in one JSON file. A profile holds the voice choices for one way of speaking. The app keeps one active profile at a time. Each profile names an engine, a voice, speed, pitch, effects, and text processing.

## What it does

- Loads the config file at startup, or uses defaults when no file exists – `load_or_default` in `src-tauri/src/config/mod.rs`.
- Saves all settings in one write – `set_config` in `src-tauri/src/commands/config.rs`.
- Resets the file to defaults – `reset_config` in `src-tauri/src/commands/config.rs`.
- Validates a config without saving it – `validate_config` in `src-tauri/src/commands/config.rs`.
- Lists, creates, duplicates, renames, deletes, and switches profiles – `ProfileManager` in `src/lib/components/engine/profile-manager.svelte`. Changes reach the backend through `set_config`. Switching uses `set_active_profile` in `src-tauri/src/commands/tts/profiles.rs`.
- Switches the active profile from the footer and reports the active engine's availability – `src/lib/components/layout/app-footer.svelte`.
- Exports and imports the whole config, and single profiles – `import-export-settings.svelte` and `profile-export-dialog.svelte`.
- Auto-saves profile edits when the experimental switch and the auto-save option are both on – `src/routes/voices/+page.svelte`.

Terms follow the [glossary](../../glossary.md). Config keys and defaults for users appear in [config](../../operations/config.md).

## Components (C4 level 3)

```mermaid
flowchart TB
    subgraph ui["Frontend"]
        settings["Settings page<br/>settings-page.svelte"]
        voices["Voices page<br/>routes/voices"]
        pm["Profile manager<br/>profile-manager.svelte"]
        footer["Footer profile switch<br/>app-footer.svelte"]
        io["Import and export<br/>import-export-settings, profile-export-dialog"]
        pv["Profile validation<br/>profile-validation.ts"]
    end
    subgraph core["Rust core"]
        cmds["Config commands<br/>commands/config.rs"]
        prof["Profile commands<br/>commands/tts/profiles.rs"]
        model["Config model<br/>config/mod.rs, config/tts.rs"]
        migr["Migrations<br/>config/mod.rs, config/tts.rs"]
        secrets["Secrets<br/>secrets.rs"]
    end
    file[("config.json<br/>CopySpeech config dir")]

    settings -->|"get_config, set_config, reset_config"| cmds
    voices -->|"get_config, set_config"| cmds
    pm -->|"set_active_profile"| prof
    footer -->|"set_active_profile"| prof
    io --> pv
    io -->|"validate_config"| cmds
    cmds --> model
    prof --> model
    model --> migr
    model --> secrets
    model -->|"read and write"| file
```

| Component          | Responsibility                                                       | Code                                                         |
| ------------------ | -------------------------------------------------------------------- | ------------------------------------------------------------ |
| Config model       | Typed `AppConfig`, `TtsConfig`, `VoiceProfile`, load, save, defaults | `src-tauri/src/config/mod.rs`, `src-tauri/src/config/tts.rs` |
| Config commands    | Get, set, reset, validate, and existence checks                      | `src-tauri/src/commands/config.rs`                           |
| Profile commands   | Switch the active profile and save it                                | `src-tauri/src/commands/tts/profiles.rs`                     |
| Migrations         | Move older `schema_version` values to the current one                | `src-tauri/src/config/mod.rs`, `src-tauri/src/config/tts.rs` |
| Secrets            | Read keys from `.env` and report their source                        | `src-tauri/src/secrets.rs`                                   |
| Profile manager    | Edit the profile list in the browser                                 | `src/lib/components/engine/profile-manager.svelte`           |
| Profile validation | Check and normalize imported profiles                                | `src/lib/components/engine/profile-validation.ts`            |

## Depends on / used by

- Uses: the config directory from the `dirs` crate, `secrets.rs` for environment keys, the engine catalog for valid engine names, `persist_with_autostart` for the launch-at-login setting.
- Used by: the engines, voices, playback, trigger, HUD, history, and hotkey features. Each reads its settings from the active `AppConfig` in memory.

## See also

[Data](data.md) · [States](states.md) · [Flows](flows.md) · [Engines](../engines/README.md) · [Playback](../playback/README.md)
