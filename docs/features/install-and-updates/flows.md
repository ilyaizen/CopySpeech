---
title: Install and updates – flows
owner: TBD
sources:
  - src/lib/components/update-checker.svelte
  - src-tauri/src/commands/update.rs
  - src-tauri/src/commands/install.rs
  - src-tauri/src/autostart.rs
  - src-tauri/src/browser_registration.rs
  - scripts/version-bumper.mjs
  - scripts/lib/copyspeech-engine-install.sh
  - scripts/lib/copyspeech-engine-install.ps1
  - .github/workflows/build-windows.yml
  - .github/workflows/build-macos.yml
  - .github/workflows/build-linux.yml
verified: deb7653
status: current
---

# Install and updates – flows

## Check for an update

```mermaid
sequenceDiagram
    participant U as Update checker
    participant C as Config
    participant G as GitHub manifest
    U->>C: read update_checks_enabled
    alt enabled, running in Tauri
        U->>G: check (once at mount)
        alt update available
            G-->>U: version and notes
            U->>U: show available status
        else no update
            G-->>U: none
        end
    else disabled
        U->>U: no request
    end
```

Code: `src/lib/components/update-checker.svelte`.

- The footer mounts the checker, and the check runs once at mount.
- The Settings page mounts a second checker with automatic checks off.
- Manual check: the button runs the same check. "Up to date" shows for 3 seconds.
- Errors map to unreachable, signature, or network messages, by matching words in the error text.

> Inferred: the matching depends on the updater plugin's error wording.

## Download and install

1. The user clicks install on an available update.
2. The checker runs the check again to get a fresh manifest.
3. The updater downloads the installer and verifies the signature.
4. The app relaunches.

Signature verification runs inside the updater plugin. The repository does not contain that code.

## Release

1. The maintainer runs `bun run bump`, or `bump:minor` or `bump:major`. `scripts/version-bumper.mjs` edits the version files. The script does not commit or tag.
2. The maintainer starts the three build workflows by hand.
3. Each workflow builds the frontend and runs the Tauri action to create a draft release.
4. Windows and Linux also build the companion zip. Windows builds the host executable.
5. The Linux job repacks the AppImage, signs it, and updates `latest.json`.
6. The maintainer publishes the draft. The latest-release URL serves published releases only.

> Inferred: the latest-release URL does not serve drafts.

## Installers per OS

**Windows.** The build ships an NSIS setup and an MSI. The engine scripts and the host executable are bundled. Engine installs open a visible PowerShell console. At launch the app writes the Chrome host registration. Launch-at-login writes a current-user Run key.

**macOS.** The build ships a DMG for Intel only. Launch-at-login writes a LaunchAgent plist with the label `com.copyspeech.tts`. The app does not register a browser host.

**Linux.** The build ships AppImage, deb, and rpm packages. Engine installs run through bash. Launch-at-login writes an XDG desktop file. The browser host is registered only by the manual `browser-native-host/install-linux.sh` script.

## Engine install

1. The engine dialog reads the engine status.
2. The user chooses install. The backend runs the matching script and streams its output as `install-progress` events.
3. The dialog shows the result.

Uninstall follows the same path with the uninstall script.

Model downloads check pinned sha256 values in the install scripts. Some extra-engine downloads have no checksum. Details are in the data and security notes for the release pipeline.

> Inferred: the uninstall argument name for Windows does not match the script's parameter name. Not run.

## See also

[Data](data.md) · [States](states.md) · [README](README.md)
