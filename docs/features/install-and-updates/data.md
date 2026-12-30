---
title: Install and updates – data
owner: TBD
sources:
  - src-tauri/tauri.conf.json
  - src-tauri/tauri.windows.conf.json
  - src-tauri/Cargo.toml
  - src-tauri/src/config/general.rs
  - src-tauri/src/commands/install.rs
  - src/lib/version.ts
  - package.json
  - browser-extension/manifest.json
  - .github/workflows/build-linux.yml
  - scripts/version-bumper.mjs
verified: deb7653
status: current
---

# Install and updates – data

The update feature uses one JSON manifest on GitHub and a key pair for signing. The app stores one flag in its config.

## Update manifest

| Item                  | Value                                                                         | Code                                                              |
| --------------------- | ----------------------------------------------------------------------------- | ----------------------------------------------------------------- |
| Endpoint              | `https://github.com/ilyaizen/CopySpeech/releases/latest/download/latest.json` | `src-tauri/tauri.conf.json` `plugins.updater.endpoints`           |
| Public key            | Stored in `plugins.updater.pubkey`                                            | `src-tauri/tauri.conf.json`                                       |
| Install mode, Windows | `passive`                                                                     | `src-tauri/tauri.conf.json` `plugins.updater.windows.installMode` |

The manifest format is defined by the Tauri updater. The repository does not define its fields. The release workflows write the signature and URL for each platform.

Linux release jobs also edit the manifest after the AppImage repack. They set the Linux entry and its signature, check the result, and upload it again – `.github/workflows/build-linux.yml`.

## Signing keys

| Key          | Where it lives                                                                                     |
| ------------ | -------------------------------------------------------------------------------------------------- |
| Public key   | `src-tauri/tauri.conf.json`                                                                        |
| Private key  | CI secret `TAURI_SIGNING_PRIVATE_KEY`                                                              |
| Key password | Environment variable `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`, set to an empty string in the Linux job |

## Version sources

The app version is `0.3.5` in these files:

| File                                           | Use                                |
| ---------------------------------------------- | ---------------------------------- |
| `package.json`                                 | Release tag and companion zip name |
| `src-tauri/tauri.conf.json`                    | Installed app version              |
| `src-tauri/Cargo.toml`                         | Crate version                      |
| `src/lib/version.ts`                           | Footer label                       |
| `src-tauri/src/config/mod.rs` `CONFIG_VERSION` | Config stamp                       |

`scripts/version-bumper.mjs` updates these files. The browser extension is not in the bumper. Its `package.json` and `manifest.json` carry their own version.

> Inferred: the companion zip uses the app version in its name, but its manifest version comes from the extension files.

## Config flag

| Key                             | Default | Code                                                             |
| ------------------------------- | ------- | ---------------------------------------------------------------- |
| `general.update_checks_enabled` | `true`  | `src-tauri/src/config/general.rs`, `src-tauri/src/config/mod.rs` |

The test fixture sets this flag to `false`. Tests only.

## Release tag

Release tags have the form `v<version>`. The workflows read the version from `package.json`, unless a manual `tag` input is given. Release notes come from the matching section of `CHANGELOG.md`.

## Engine install scripts

| Script                                                                  | Engines                                                          |
| ----------------------------------------------------------------------- | ---------------------------------------------------------------- |
| `scripts/install-engine.sh`, `scripts/install-engine.ps1`               | uv, Kale TTS, tiny-voca                                          |
| `scripts/install-extra-engines.sh`, `scripts/install-extra-engines.ps1` | Kitten, Kokoro, Piper, Pocket, Qwen, Tontaube Flash, NeuTTS Mini |
| `scripts/uninstall-engine.sh`, `scripts/uninstall-engine.ps1`           | Any engine                                                       |

The mapping from engine id to script is in `src-tauri/src/commands/install.rs`. Shared helpers are in `scripts/lib/`.

## See also

[Flows](flows.md) · [States](states.md) · [README](README.md)
