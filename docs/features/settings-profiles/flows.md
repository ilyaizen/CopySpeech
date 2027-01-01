---
title: Settings and profiles – flows
owner: TBD
sources:
  - src-tauri/src/main.rs
  - src-tauri/src/config/mod.rs
  - src-tauri/src/commands/config.rs
  - src-tauri/src/commands/tts/profiles.rs
  - src/lib/components/settings-page.svelte
  - src/lib/components/engine/profile-manager.svelte
  - src/lib/components/layout/app-footer.svelte
  - src/lib/components/settings/import-export-settings.svelte
  - src/routes/voices/+page.svelte
  - src/lib/stores/auto-save.svelte.ts
verified: deb7653
status: current
---

# Settings and profiles – flows

## Startup load

```mermaid
sequenceDiagram
    participant App as main.rs
    participant Cfg as config/mod.rs
    participant File as config.json
    App->>Cfg: load_or_default()
    Cfg->>File: read
    alt file missing or unreadable
        Cfg-->>App: defaults
    else parse fails
        Cfg-->>App: defaults (warning logged)
    else parsed
        Cfg->>Cfg: run migrations, clamp speed and pitch
        Cfg-->>App: AppConfig
    end
    App->>App: store in Mutex, prewarm active profile
```

Code: `src-tauri/src/main.rs`, `src-tauri/src/config/mod.rs` (`load_or_default_from`).

> Inferred: a file that fails to parse is replaced with defaults on the next save.

## Save from the settings or voices page

```mermaid
sequenceDiagram
    participant UI as Settings or Voices page
    participant Cmd as set_config
    participant Cfg as config/mod.rs
    participant App as Side effects
    UI->>Cmd: set_config(full AppConfig)
    Cmd->>Cmd: validate
    Cmd->>Cmd: stamp version, drop keys equal to env
    Cmd->>App: tray visibility
    Cmd->>Cfg: save to config.json
    Cmd->>Cmd: replace in-memory config
    Cmd->>App: hotkey, prewarm, ducking
    Cmd-->>UI: emit config-changed
```

Code: `src-tauri/src/commands/config.rs` (`set_config`), `src-tauri/src/config/mod.rs` (`save`).

The write goes straight to `config.json`. The app does not write a temporary file and rename it.

## Switch the active profile

1. The footer or the profile manager calls `set_active_profile` – `src-tauri/src/commands/tts/profiles.rs`.
2. The command rejects an unknown id.
3. It sets `active_profile_id`, syncs the mirror, and saves.
4. It prewarms the new engine and emits `config-changed`.

Code: `src-tauri/src/commands/tts/profiles.rs`, `src/lib/components/layout/app-footer.svelte`, `src/lib/components/engine/profile-manager.svelte`.

The profile manager saves at once when the user picks a profile. Choosing a profile does not wait for the Save button. A new or duplicated profile that is not yet saved cannot be picked. The backend rejects its id.

## Create, duplicate, rename, delete

These actions change the page-local copy only – `profile-manager.svelte`. The change reaches disk when the user saves, or when auto-save runs.

- New profile: from a preset or from blank.
- Duplicate: copies the active profile.
- Rename: edits the name field.
- Delete: asks for confirmation first.

Auto-save runs only when the experimental switch and the auto-save option are on – `src/routes/voices/+page.svelte`. It waits 800 ms after the last change – `src/lib/stores/auto-save.svelte.ts`.

## Reset to defaults

1. The user clicks Reset (`settings/import-export-settings.svelte:179`), which opens a drawer. The confirm button (`:310`) calls `handleReset` (`:151-160`).
2. `handleReset` awaits the page's `resetToDefaults` (`settings-page.svelte:513`, `onReset`), then closes the drawer (`:154`).
3. `resetToDefaults` calls `reset_config`, which syncs listening, tray, and debug state.
4. `reset_config` deletes `config.json` (`commands/config.rs:35-43`).
5. `reset_config` replaces the in-memory config with defaults (`commands/config.rs:54`).
6. The page fetches its copy again (`loadConfig`, `settings-page.svelte:267`). It then applies the font and language from that copy (`settings-page.svelte:268-270`). The window does not reload.
7. The page emits `config-changed` (`settings-page.svelte:274`). Every listener re-syncs, including the shell (`+layout.svelte:137`), so the theme, language, and font update at once.
8. `handleReset` navigates to `/onboarding` (`settings/import-export-settings.svelte:155`). The onboarding page reads `get_onboarding_status` (`routes/onboarding/+page.svelte:90`). Finishing it calls `complete_onboarding` (`:130`) and navigates to `/` (`:139`).

Code: `src-tauri/src/commands/config.rs` (`reset_config`).

`reset_config` does not emit `config-changed`. The page emits it after the command, so the reset reaches the other windows too. The global hotkey is not re-registered: `reset_config` has no hotkey call (`commands/config.rs:17-81`), so the shortcut keeps its current registration until the next register call.

The setup wizard opens at once: step 8 above navigates to `/onboarding` after the reset. Relaunching the app is not needed.

## Import and export

- Config export: writes the page's copy as JSON – `import-export-settings.svelte`.
- Config import: parses the file in the browser, checks required keys, calls `validate_config`, then sets the page's copy. Nothing reaches disk until Save.
- Profile export and import: `profile-export-dialog.svelte`, `profile-validation.ts`. Import validates and normalizes the profile, then selects it. Nothing reaches disk until Save.

## Other writers of the active profile

- Restore from history overwrites the saved profile's speed – `play-page.svelte`. See [history and cache](../history-cache/README.md).
- The effects page saves changes to the active profile – `effects-page.svelte`.
- The HTTP control server can save the active profile. It does not emit `config-changed` – `src-tauri/src/control_server.rs`. See [external control](../external-control/README.md).

## See also

[Data](data.md) · [States](states.md) · [README](README.md)
