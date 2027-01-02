---
title: Operations – Configuration
owner: TBD
sources:
  - src-tauri/src/config/**
  - src-tauri/src/secrets.rs
  - src-tauri/src/paths.rs
  - src-tauri/src/main.rs
  - src-tauri/src/commands/config.rs
  - src-tauri/src/commands/install.rs
  - src-tauri/src/commands/update.rs
  - src-tauri/src/commands/onboarding.rs
  - src-tauri/src/commands/playback.rs
  - src-tauri/src/commands/tts/profiles.rs
  - src-tauri/src/control_server.rs
  - src-tauri/src/hotkey.rs
  - src-tauri/src/tray.rs
  - src-tauri/src/clipboard/mod.rs
  - src-tauri/src/post_process/mod.rs
  - src-tauri/src/commands/post_process.rs
  - src/lib/components/settings-page.svelte
  - src/lib/components/play-page.svelte
  - src/lib/components/effects-page.svelte
  - src/routes/+page.svelte
  - src/lib/components/settings/advanced-settings.svelte
  - src/lib/components/settings/other-settings.svelte
  - src/lib/components/settings/general-settings.svelte
  - src/lib/components/settings/hotkey-settings.svelte
  - src/lib/components/settings/history-settings.svelte
  - src/lib/components/update-checker.svelte
  - vite.config.js
  - browser-native-host/src/main.rs
  - browser-native-host/install-linux.sh
  - scripts/copyspeech.mjs
  - scripts/install-engine.ps1
  - scripts/install-extra-engines.ps1
  - scripts/uninstall-engine.ps1
  - scripts/lib/copyspeech-engine-install.ps1
  - scripts/lib/copyspeech-engine-install.sh
verified: deb7653
status: current
---

# Configuration

The app reads three inputs: environment variables, a `.env` file beside the app, and `config.json`. For cloud keys, a non-empty environment value wins over the value in `config.json` (`src-tauri/src/secrets.rs`, `resolve`).

## Config file

- Path: `<config dir>/CopySpeech/config.json` (`src-tauri/src/config/mod.rs`, `config_path`). The folder name comes from `APP_DIR` in `src-tauri/src/paths.rs`. On Windows, the config dir is `%APPDATA%`.
- > Inferred: On Linux and macOS, the config dir comes from the `dirs` crate. That is `~/.config` on Linux and `~/Library/Application Support` on macOS.
- Load: at startup (`src-tauri/src/main.rs`, setup, `config::load_or_default`). Update checks read the flag at startup (`src/lib/components/update-checker.svelte`). A missing file gives defaults. A file that does not parse logs a warning and gives defaults (`load_or_default_from`).
- Writes: `config::save` runs from these paths:
  - `set_config`, called by the Settings, Play, and Effects pages (`src-tauri/src/commands/config.rs`)
  - onboarding (`src-tauri/src/commands/onboarding.rs`)
  - playback commands (`src-tauri/src/commands/playback.rs`)
  - voice profile commands (`src-tauri/src/commands/tts/profiles.rs`)
  - the control server (`src-tauri/src/control_server.rs`)
- Hand edits: no file watcher exists in `src-tauri/src`.
  > Inferred: A hand edit applies after a restart. The next save replaces the file with the in-memory config.
- Migrations: forward only. Steps run when `tts.schema_version` is below 3 through 8 (`load_or_default_from`). A new config starts at schema 8 (`src-tauri/src/config/tts.rs`, `TtsConfig::default`). No downgrade step exists.
- Legacy folder: at startup, `CopySpeak` moves to `CopySpeech` and never overwrites (`src-tauri/src/paths.rs`, `migrate_legacy_data_dirs`; called from `src-tauri/src/main.rs`).
- `version`: the app version. The app writes it on load and on save (`CONFIG_VERSION`, `mod.rs`). It is informational only.

## Top-level sections

`AppConfig` holds these sections (`src-tauri/src/config/mod.rs`, `AppConfig`). Defaults come from `AppConfig::default` and each section's `Default` impl.

| Section                      | Holds                                                | Default                                                                    | Read in                  |
| ---------------------------- | ---------------------------------------------------- | -------------------------------------------------------------------------- | ------------------------ |
| `version`                    | App version stamp                                    | Current app version                                                        | `config/mod.rs`          |
| `general`                    | Startup, tray, language, and runtime flags           | See flags below                                                            | `config/general.rs`      |
| `trigger`                    | Double-copy listening, copy window, max text length  | Listening on; window 1500 ms; max text length 100000                       | `config/trigger.rs`      |
| `tts`                        | Engines, voice profiles, engine options              | Active engine `kale`; profiles Kale TTS - Kenzie, tiny-voca - M2, and Edge | `config/tts.rs`          |
| `playback`                   | Volume, retrigger mode, streaming, captions, ducking | Volume 100; retrigger `Interrupt`; streaming on                            | `config/playback.rs`     |
| `hud`                        | Playback overlay                                     | Off; bottom left; 300 × 100; opacity 0.85                                  | `config/hud.rs`          |
| `output`                     | Save each reading to a folder                        | Off; empty folder; `copyspeech-{compact_datetime}-{seq}.wav`               | `config/output.rs`       |
| `history`                    | Speech history and cache                             | Off; persistent storage; keep latest 15                                    | `config/output.rs`       |
| `hotkey`                     | Global shortcut                                      | Off; `Win+Shift+A`                                                         | `config/hotkey.rs`       |
| `sanitization`, `pagination` | Text cleanup and splitting                           | See `Default` impls                                                        | `config/sanitization.rs` |
| `post_process`               | Post-processing providers                            | See `Default` impl                                                         | `config/post_process.rs` |

Per-profile engine settings are in [profile engine settings](../profile-engine-settings.md).

## Environment variables

| Variable                                                                                                                                                                                   | Default                                                                       | Effect                                                                                                                                                                           | Set by                              | Secret           | Read in                                                                                                  |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------- | ---------------- | -------------------------------------------------------------------------------------------------------- |
| `COPYSPEECH_CONTROL_ADDR` (legacy `COPYSPEAK_CONTROL_ADDR`)                                                                                                                                | `127.0.0.1:43117`                                                             | Control server address. A non-loopback address stops the server from starting.                                                                                                   | You, or the shell that runs the CLI | No               | `control_server.rs` (`start`, `is_loopback_addr`); `scripts/copyspeech.mjs`                              |
| `COPYSPEECH_BROWSER_PIPE` (legacy `COPYSPEAK_BROWSER_PIPE`)                                                                                                                                | `\\.\pipe\copyspeech-browser` on Windows; `copyspeech-browser.sock` elsewhere | Endpoint the native host connects to. A relative name resolves under `XDG_RUNTIME_DIR`, or `/tmp/<user>.runtime-1800` when that is unset.                                        | You                                 | No               | `browser-native-host/src/main.rs` (`run`, `resolve_endpoint`)                                            |
| `COPYSPEECH_HOST_BIN`                                                                                                                                                                      | `browser-native-host/target/debug/copyspeech-browser-host`                    | Build-time path to the native host for the Linux install script.                                                                                                                 | You                                 | No               | `browser-native-host/install-linux.sh`                                                                   |
| `COPYSPEECH_WEB`                                                                                                                                                                           | Unset                                                                         | `1` or `true` sets `VITE_IS_WEB`, which selects the landing page. The `Dockerfile` sets `1`.                                                                                     | You, or the `Dockerfile`            | No               | `vite.config.js` (`define`); `src/routes/+page.svelte`                                                   |
| `TAURI_DEV_HOST`                                                                                                                                                                           | Unset                                                                         | Host for the Vite dev server. Also turns on hot reload on port 5174.                                                                                                             | You, for dev on another host        | No               | `vite.config.js`                                                                                         |
| `WAYLAND_DISPLAY`                                                                                                                                                                          | Set by a Wayland session                                                      | On Linux, the app skips global shortcut registration when this is set.                                                                                                           | Desktop session                     | No               | `src-tauri/src/hotkey.rs`                                                                                |
| `GDK_BACKEND`, `WEBKIT_DISABLE_DMABUF_RENDERER`                                                                                                                                            | Unset (GTK/WebKit defaults)                                                   | The app leaves both unset so Linux sessions use native Wayland and accelerated compositing. Set `WEBKIT_DISABLE_DMABUF_RENDERER=1` if a hybrid NVIDIA GPU shows a blank webview. | You, to override                    | No               | `src-tauri/src/main.rs` (Linux block)                                                                    |
| `COPYSPEECH_NONINTERACTIVE`                                                                                                                                                                | Unset                                                                         | `1` makes the installer helpers return defaults and skip prompts. The app sets `1` for installers it starts.                                                                     | App                                 | No               | `commands/install.rs`; `scripts/lib/copyspeech-engine-install.ps1`, `.sh`                                |
| `COPYSPEECH_PAUSE_ON_EXIT`                                                                                                                                                                 | Unset                                                                         | `1` keeps an installer console open at exit.                                                                                                                                     | App, or you                         | No               | `commands/install.rs`; `scripts/install-engine.ps1`; `install-extra-engines.ps1`; `uninstall-engine.ps1` |
| `COPYSPEECH_INSTALL_LOG`                                                                                                                                                                   | Unset                                                                         | Log file for the PowerShell installer helpers.                                                                                                                                   | You                                 | No               | `scripts/lib/copyspeech-engine-install.ps1`                                                              |
| `OPENAI_API_KEY`, `ELEVENLABS_API_KEY`, `CARTESIA_API_KEY`, `FISH_API_KEY`, `XAI_API_KEY`, `MISTRAL_API_KEY`, `GEMINI_API_KEY` or `GOOGLE_API_KEY`, `MICROSOFT_API_KEY` or `AZURE_API_KEY` | Unset                                                                         | The key for that engine. A non-empty value wins over the key in `config.json`. Settings do not save a key that equals the env value.                                             | You, in the shell or `.env`         | Yes              | `commands/config.rs` (`ENGINE_API_KEY_ENV_VARS`, `get_env_key_sources`, `set_config`)                    |
| `POST_PROCESS_API_KEY`                                                                                                                                                                     | Unset                                                                         | Key for the post-processing provider. A non-empty value wins over the provider key in `config.json`.                                                                             | You, in the shell or `.env`         | Yes              | `post_process/mod.rs`; `commands/post_process.rs`; `commands/config.rs`                                  |
| `MICROSOFT_ENDPOINT`                                                                                                                                                                       | Unset                                                                         | Endpoint for Microsoft TTS. A non-empty value wins over the config value.                                                                                                        | You, in the shell or `.env`         | No               | `commands/config.rs`                                                                                     |
| `.env` file                                                                                                                                                                                | Absent                                                                        | Loaded at startup into the process environment. Lookup: `.env` beside the executable. On Windows, if that file is absent, `%LOCALAPPDATA%\CopySpeak\.env`.                       | You                                 | Can hold secrets | `src-tauri/src/secrets.rs` (`load_dotenv`, `select_dotenv_path`)                                         |

The `.env` format is `KEY=VALUE` per line. Lines starting with `#` are comments. The parser takes no quotes or escapes (`parse_dotenv`). Malformed lines are skipped. The app logs their line numbers, never their values. Git ignores `.env` and `.env.*` (`.gitignore`).

## Runtime flags

These flags live in `config.json`. Each one changes behavior at runtime.

| Flag                            | Default                                                   | Effect                                                                                                                                                                                                                                                                                       | Who changes it                                 | Read in                                                                                               |
| ------------------------------- | --------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| `general.experimental_enabled`  | On for new configs. Off when an older file lacks the key. | Master switch for Experimental features. Off hides them in the UI and turns off hotkey, history, and HUD. Saved values stay in the file. The Experimental section in Settings stays hidden until the Sanitization row's info button is clicked seven times; seven more clicks hide it again. | Advanced settings (`advanced-settings.svelte`) | `config/general.rs`; `config/mod.rs` (`effective_hotkey`, `is_history_effective`, `is_hud_effective`) |
| `general.effects_enabled`       | On for new configs. Off when an older file lacks the key. | Effects on or off. The toggle shows only while Experimental is on.                                                                                                                                                                                                                           | Advanced settings (`advanced-settings.svelte`) | `config/general.rs`                                                                                   |
| `general.mono_font_enabled`     | Off                                                       | Sets the interface font to IBM Plex Mono.                                                                                                                                                                                                                                                    | Advanced settings (`advanced-settings.svelte`) | `config/general.rs`; `routes/+layout.svelte`                                                          |
| `general.update_checks_enabled` | On                                                        | Off skips the startup update check.                                                                                                                                                                                                                                                          | Other settings (`other-settings.svelte`)       | `config/general.rs`; `update-checker.svelte`                                                          |
| `general.debug_mode`            | Off                                                       | Turns debug logging on or off. The app applies it on save and through the `set_debug_mode` command.                                                                                                                                                                                          | Other settings (`other-settings.svelte`)       | `config/general.rs`; `commands/config.rs`; `logging.rs`                                               |
| `general.start_minimized`       | On                                                        | On later starts, the window stays in the tray when a config exists and the tray is available.                                                                                                                                                                                                | General settings (`general-settings.svelte`)   | `config/mod.rs`; `main.rs`; `tray.rs` (`should_start_hidden`)                                         |
| `trigger.listen_enabled`        | On                                                        | Turns double-copy listening on or off. The app sets the flag that the clipboard listener reads.                                                                                                                                                                                              | Settings page (`settings-page.svelte`)         | `config/trigger.rs`; `commands/config.rs`; `clipboard/mod.rs`                                         |
| `hotkey.enabled`                | Off                                                       | Registers the shortcut in `hotkey.shortcut`. Off while Experimental is off.                                                                                                                                                                                                                  | Hotkey settings (`hotkey-settings.svelte`)     | `config/hotkey.rs`; `config/mod.rs` (`effective_hotkey`)                                              |
| `hud.enabled`                   | Off                                                       | Shows the HUD overlay during playback. Off while Experimental is off.                                                                                                                                                                                                                        | Advanced settings (`advanced-settings.svelte`) | `config/hud.rs`; `config/mod.rs` (`is_hud_effective`)                                                 |
| `history.enabled`               | Off                                                       | Turns speech history on. Off while Experimental is off.                                                                                                                                                                                                                                      | History settings (`history-settings.svelte`)   | `config/output.rs`; `config/mod.rs` (`is_history_effective`)                                          |

## Open questions

- Keep the `COPYSPEAK_*` legacy names working? (owner: TBD)
- What happens when an older build reads a newer `config.json`? The repo does not cover this. (owner: TBD)
- Apply hand edits without a restart? (owner: TBD)
