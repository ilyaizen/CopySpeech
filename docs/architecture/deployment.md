---
title: Architecture – Deployment
owner: TBD
sources:
  - .github/workflows/*.yml
  - src-tauri/tauri.conf.json
  - src-tauri/tauri.windows.conf.json
  - src-tauri/Cargo.toml
  - browser-native-host/Cargo.toml
  - browser-extension/build.mjs
  - scripts/version-bumper.mjs
  - package.json
  - src/lib/version.ts
  - CHANGELOG.md
  - Dockerfile
  - nginx.conf
verified: deb7653
status: current
---

# Deployment

Two things ship. The desktop app ships as installers on GitHub Releases. The landing page ships as a container image for Coolify.

```mermaid
flowchart TB
    subgraph dev["Maintainer"]
        bump["Version bump<br/>scripts/version-bumper.mjs"]
        manual["Manual workflow run<br/>Optional tag input"]
    end
    subgraph gh["GitHub"]
        build["Build workflows<br/>Windows, macOS Intel, Linux"]
        draft["Draft release<br/>Installers, companion zip, latest.json"]
        published["Published release<br/>Target of releases/latest"]
    end
    subgraph users["End-user machines"]
        installed["Installed app<br/>Tauri updater"]
    end
    subgraph coolify["Coolify"]
        image["Landing image<br/>nginx on port 80"]
    end
    bump --> manual --> build --> draft
    draft -->|"Maintainer publishes"| published
    published -->|"Update check reads latest.json"| installed
```

## Environments

| Environment       | Location                                                        | Where it runs            | Deployed by                                            | Data                                                           |
| ----------------- | --------------------------------------------------------------- | ------------------------ | ------------------------------------------------------ | -------------------------------------------------------------- |
| Developer machine | `http://localhost:5173` (`src-tauri/tauri.conf.json`, `devUrl`) | Contributor machine      | `bun run tauri dev` (`README.md`, Development)         | Local JSON files and cached audio                              |
| Desktop release   | `releases/latest/download/latest.json` on GitHub                | End-user machines        | Build workflows, then a maintainer publishes           | Local files. Text goes to a provider when a cloud engine runs. |
| Landing page      | `copyspeech.ilyaizen.link` (`Dockerfile:1`)                     | Coolify (`Dockerfile:1`) | Coolify builds `Dockerfile`. Trigger TBD (owner: TBD). | Static files and Rybbit analytics                              |
| Staging           | TBD (owner: TBD)                                                | TBD                      | TBD                                                    | TBD                                                            |

## Desktop release

Each platform builds in its own workflow. All three workflows start by hand.

| Platform    | Runner           | Installers                                                     | Native host                                                    | Workflow                                  |
| ----------- | ---------------- | -------------------------------------------------------------- | -------------------------------------------------------------- | ----------------------------------------- |
| Windows x64 | `windows-latest` | Setup `.exe` and `.msi` (`README.md`, Install)                 | Built, bundled, and registered for Chrome at launch            | `.github/workflows/build-windows.yml:19`  |
| macOS Intel | `macos-15-intel` | `.dmg`. Apple Silicon runs it through Rosetta 2 (`README.md`). | Not built                                                      | `.github/workflows/build-macos.yml:19`    |
| Linux       | `ubuntu-22.04`   | `.AppImage`, `.deb`, `.rpm` (`README.md`)                      | Manual install script (`browser-native-host/install-linux.sh`) | `.github/workflows/build-linux.yml:19-22` |

### Steps

1. Set the version. Run `bun run bump`, `bun run bump:minor`, or `bun run bump:major` (`package.json:23-25`). The script edits `package.json`, `src-tauri/tauri.conf.json`, `src-tauri/Cargo.toml`, `src/lib/version.ts`, and `src-tauri/src/config/mod.rs`. A manual bump covers `browser-extension/manifest.json` (`scripts/version-bumper.mjs:18`).
2. Write the changelog section for the version. Each build reads that section from `CHANGELOG.md` for release notes (`build-windows.yml:58-65`, `build-linux.yml:75`, `build-macos.yml:56`).
3. Start the builds. Run one or more workflows by hand in GitHub Actions. The optional `tag` input defaults to `v<version>` from `package.json`.
4. Build in each job. The job installs Bun, runs `bun install` and `bun run build`, and sets up Rust. Then `tauri-apps/tauri-action@v0` builds the app with `releaseDraft: true`.
5. Add the platform steps:
   - Windows builds the native host with Cargo and bundles it (`build-windows.yml:108-110`, `src-tauri/tauri.windows.conf.json`). It attaches the companion zip (`build-windows.yml:125-130`).
   - Linux repacks the AppImage, signs it again, rewrites `latest.json`, and uploads the files (`build-linux.yml:140`, `build-linux.yml:234-268`).
6. Publish. > Inferred: A maintainer publishes the draft by hand. No workflow step publishes it.
7. Update. Installed apps read `latest.json` from the latest published release (`src-tauri/tauri.conf.json`, `plugins.updater.endpoints`). They check the update signature with the public key in the same file. Windows installs updates in passive mode (`plugins.updater.windows.installMode`).

> Inferred: GitHub's `releases/latest` link skips draft releases.

Known gap: The version script also edits a `**Current Version:**` line in `README.md`. This README has no such line, so that edit does nothing (`scripts/version-bumper.mjs:26`).

Rollback steps live in [deploy and rollback](../operations/deploy-and-rollback.md).

## Landing page

1. Coolify builds the image from `Dockerfile` (`Dockerfile:1`). The repository does not show the build trigger.
2. Bun builds the web UI with `COPYSPEECH_WEB=1` (`Dockerfile:9-10`). The flag sets `VITE_IS_WEB` (`vite.config.js:93-94`), which selects the landing page.
3. The second stage copies `nginx.conf` and the build output (`Dockerfile:13-14`). The image runs `nginx -t` at build time (`Dockerfile:16`). nginx listens on port 80 (`nginx.conf`, `listen 80`).

Local setup steps live in [local setup](../operations/local-setup.md).

## Open questions

- Which trigger starts the Coolify build, and who can change it? (owner: TBD)
- Is there a staging environment? If so, where does it run? (owner: TBD)
- Who checks a draft release before someone publishes it? No workflow runs `bun run check` or `bun run test`. (owner: TBD)
- Does the macOS build need the browser native host? `build-macos.yml` builds none. (owner: TBD)
- Are Windows installers code-signed? `src-tauri/tauri.conf.json` sets no certificate thumbprint. (owner: TBD)
- Does `scripts/version-bumper.mjs` still need its `README.md` step? (owner: TBD)

Next: [containers](c4-containers.md), [non-functional requirements](nfr.md).
