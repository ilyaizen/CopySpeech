---
title: Install and updates – overview
owner: TBD
sources:
  - src-tauri/tauri.conf.json
  - src-tauri/tauri.windows.conf.json
  - src-tauri/src/commands/update.rs
  - src-tauri/src/commands/install.rs
  - src-tauri/src/autostart.rs
  - src-tauri/src/browser_registration.rs
  - src/lib/components/update-checker.svelte
  - src/lib/components/engine/install-dialog.svelte
  - src/lib/components/settings/other-settings.svelte
  - scripts/**
  - .github/workflows/build-windows.yml
  - .github/workflows/build-macos.yml
  - .github/workflows/build-linux.yml
  - scripts/version-bumper.mjs
verified: deb7653
status: current
---

# Install and updates

This feature covers three things: how the app gets to a user's machine, how it checks for newer versions, and how optional speech engines install after the app is in place.

## What it does

- Checks for a newer app version at startup, and on a manual click – `update-checker.svelte`, `commands/update.rs`.
- Downloads and installs a signed update, then restarts – `update-checker.svelte` `installUpdate`.
- Lets the user turn update checks off – Settings, `other-settings.svelte`, key `general.update_checks_enabled`.
- Installs and removes optional engines with scripts – `commands/install.rs`, `scripts/install-engine.*`, `scripts/install-extra-engines.*`, `scripts/uninstall-engine.*`.
- Builds installers for Windows, macOS, and Linux when a maintainer starts the release workflows by hand – `.github/workflows/build-*.yml`.
- Bumps the version in the app files – `scripts/version-bumper.mjs`.
- Registers the browser host and launch-at-login entries – see [Browser companion](../browser-companion/README.md) and `src-tauri/src/autostart.rs`.

Terms follow the [glossary](../../glossary.md). Release steps are in [deployment](../../architecture/deployment.md) and [deploy and rollback](../../operations/deploy-and-rollback.md).

## Components (C4 level 3)

```mermaid
flowchart LR
    subgraph ui["Frontend"]
        upd["Update checker<br/>update-checker.svelte"]
        set["Settings toggle<br/>other-settings.svelte"]
        dlg["Engine dialog<br/>install-dialog.svelte"]
    end
    subgraph core["Rust core"]
        cmd["Update commands<br/>commands/update.rs"]
        inst["Engine install<br/>commands/install.rs"]
        auto["Autostart<br/>autostart.rs"]
    end
    gh(["GitHub release<br/>latest.json"])
    scripts["Engine scripts<br/>scripts/*.sh, scripts/*.ps1"]
    ci["Release workflows<br/>.github/workflows/build-*.yml"]

    upd -->|"Tauri updater plugin"| gh
    upd --> cmd
    set -->|"get_config, set_config"| upd
    dlg --> inst
    inst --> scripts
    ci -->|"installers, latest.json"| gh
```

| Component         | Responsibility                                           | Code                                                                                                        |
| ----------------- | -------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| Update checker    | Calls the updater, shows status, installs and relaunches | `src/lib/components/update-checker.svelte`                                                                  |
| Update commands   | Backend trigger for a check                              | `src-tauri/src/commands/update.rs`                                                                          |
| Updater config    | Endpoint, public key, install mode                       | `src-tauri/tauri.conf.json`                                                                                 |
| Engine install    | Runs install and uninstall scripts, streams progress     | `src-tauri/src/commands/install.rs`                                                                         |
| Engine scripts    | Fetch and set up each optional engine                    | `scripts/install-engine.*`, `scripts/install-extra-engines.*`, `scripts/uninstall-engine.*`, `scripts/lib/` |
| Release workflows | Build and sign installers per OS                         | `.github/workflows/build-windows.yml`, `build-macos.yml`, `build-linux.yml`                                 |
| Version bumper    | Writes the new version into the app files                | `scripts/version-bumper.mjs`                                                                                |

## Depends on / used by

- Uses: the Tauri updater and process plugins, GitHub Releases, the engine scripts, PowerShell on Windows, bash on Linux and macOS.
- Used by: every user of the app, and maintainers who publish releases.

## Supported platforms

| OS      | Installer                   | Architecture | Autostart            |
| ------- | --------------------------- | ------------ | -------------------- |
| Windows | `-setup.exe` and `.msi`     | x64          | Current-user Run key |
| macOS   | `.dmg`                      | Intel        | LaunchAgent          |
| Linux   | `.AppImage`, `.deb`, `.rpm` | x64          | XDG `.desktop` file  |

## See also

[Data](data.md) · [Flows](flows.md) · [States](states.md)
