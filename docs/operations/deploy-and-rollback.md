---
title: Operations – Deploy and rollback
owner: TBD
sources:
  - .github/workflows/**
  - package.json
  - src-tauri/tauri.conf.json
  - src-tauri/tauri.windows.conf.json
  - src-tauri/Cargo.toml
  - src-tauri/src/config/mod.rs
  - src-tauri/src/commands/update.rs
  - src/lib/components/update-checker.svelte
  - src/lib/version.ts
  - scripts/version-bumper.mjs
  - browser-extension/manifest.json
  - browser-extension/package.json
  - CHANGELOG.md
  - Dockerfile
  - nginx.conf
verified: deb7653
status: current
---

# Deploy and rollback

This repo ships two things:

- **Desktop release.** Installers, the updater manifest, and the browser companion zip. Three GitHub Actions workflows build them. They attach the results to a GitHub release.
- **Landing page image.** Built from `Dockerfile` for a Coolify host (`Dockerfile`, line 1). No workflow in this repo builds it.

Where each part runs: [deployment](../architecture/deployment.md).

## Deploy

### Desktop release

1. Bump the version with `bun run bump` (patch), `bun run bump:minor`, or `bun run bump:major` (`package.json`, `scripts`).
   `scripts/version-bumper.mjs` updates `package.json`, `src-tauri/tauri.conf.json`, `src-tauri/Cargo.toml`, `src/lib/version.ts`, and `CONFIG_VERSION` in `src-tauri/src/config/mod.rs`. Its README entry finds no match, so the README is not changed.
2. Bump `browser-extension/manifest.json` and `browser-extension/package.json` by hand. The bumper skips them. Its comment says the extension has its own release cadence (`scripts/version-bumper.mjs`).
3. Add a `## [x.y.z] - date` section to `CHANGELOG.md`. The release notes use that section (`build-windows.yml`, step "Extract changelog for current version"). Without it, the notes link to the changelog instead.
4. Commit and push the version changes.
   > Inferred: No script in the repo commits, tags, or pushes.
5. Run the workflows by hand in GitHub Actions. Each one has `workflow_dispatch` as its only trigger. Each takes an optional `tag` input. The default tag is `v<version>` from `package.json`.
   - `build-windows.yml`
   - `build-linux.yml`
   - `build-macos.yml`
6. Each run uploads to a draft release (`releaseDraft: true`). Publish the draft on GitHub.
   > Inferred: No workflow publishes the draft.

### Build jobs

| Workflow            | Runner           | Target                     | Extra steps                                                                                                                                               |
| ------------------- | ---------------- | -------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `build-windows.yml` | `windows-latest` | `x86_64-pc-windows-msvc`   | Builds the native host with `cargo` (step "Build browser companion host"). `src-tauri/tauri.windows.conf.json` bundles it. Attaches the companion zip.    |
| `build-linux.yml`   | `ubuntu-22.04`   | `x86_64-unknown-linux-gnu` | Installs system packages (step "Install Linux build dependencies"). Repacks and re-signs the AppImage. Rewrites the manifest. Attaches the companion zip. |
| `build-macos.yml`   | `macos-15-intel` | `x86_64-apple-darwin`      | Builds the app only. Apple Silicon runs the Intel build through Rosetta 2 (see [README](../../README.md#install)).                                        |

All three jobs run `bun install` and `bun run build`. Then `tauri-apps/tauri-action@v0` builds the app. Each job sets `TAURI_SIGNING_PRIVATE_KEY` from a repository secret.

### Signing and updater

- `src-tauri/tauri.conf.json` sets `createUpdaterArtifacts: true`. The build signs the updater artifacts with `TAURI_SIGNING_PRIVATE_KEY`.
- The app holds the public key at `plugins.updater.pubkey`. The endpoint is `https://github.com/ilyaizen/CopySpeech/releases/latest/download/latest.json` (`plugins.updater.endpoints`). On Windows, the updater runs in `passive` mode (`plugins.updater.windows.installMode`).
- No OS code signing is set up. `bundle.windows.certificateThumbprint` is `null`. `build-macos.yml` sets no Apple signing variables.
  > Inferred: Windows and macOS installers carry no OS signature.
- The Linux job re-signs the repacked AppImage with `bunx @tauri-apps/cli signer sign` (step "Patch and repack AppImage"). That step sets the signing password to an empty string. It does not read the repository secret with the same name, because a code comment says that secret is stale.
- The Linux job rewrites `latest.json` with the new AppImage URL and signature. Then it checks the file with `jq -e` (step "Upload patched AppImage and refresh updater manifest"). The Windows and macOS jobs do not run this step.

### Landing page image

- `Dockerfile` builds the Vite site with `COPYSPEECH_WEB=1` (line 9). Nginx 1.29 serves `/app/dist` with `nginx.conf` (lines 12 to 14). `nginx -t` runs at build time (line 16).
- Base images: `oven/bun:1.4.4` (line 4) and `nginx:1.29-alpine` (line 12).
- The `Dockerfile` runs `bun install` before it copies the rest of the repo (line 7, then line 8).
  > Inferred: The image install does not use `bun.lock`. The lockfile is also untracked (`.gitignore`, line 41).
- Coolify runs the image build. Its settings are not in this repo.

## Verify

- Each workflow run ends with every step green. The Linux `jq -e` checks fail the job when a platform entry lacks `url` or `signature`.
- The draft release holds the installers, the `.sig` files, `latest.json`, and `CopySpeech-Companion-<version>.zip`.
  > Inferred: This asset list comes from the upload steps and the tauri-action defaults. It is not checked in code.
- The repo has no post-release smoke test. (Open question below.)

## Roll back

The repo has no rollback step. Rollback policy is `TBD (owner: TBD)`.

These facts limit any rollback:

- The updater reads `releases/latest/download/latest.json`. An installed app sees the release that GitHub marks as latest.
  > Inferred: Draft releases do not count as latest.
- > Inferred: The updater offers a version only when it is newer than the installed one. Copies of a bad release that are already installed stay installed. Only a newer version fixes them.
- Re-running `build-linux.yml` for the same tag replaces the AppImage, its `.sig`, and `latest.json` (`gh release upload --clobber`, step "Upload patched AppImage and refresh updater manifest").
- Config changes are forward only. An older build reading a newer `config.json` is not covered in the repo. See [configuration](config.md).
- The repo has no rollback step for the landing page. Coolify's rollback is not in the repo.

Steps:

1. Choose the version to keep. `TBD (owner: TBD)`
2. Stop the bad release from being offered. Unpublish it, mark it, or change `latest.json`. `TBD (owner: TBD)`
3. Ship a fixed version with the steps in Deploy. This is the only path the updater supports.
   > Inferred: The updater has no downgrade path in this repo.
4. Roll back the landing page. `TBD (owner: TBD)`

## Open questions

- Who publishes draft releases, and which checks run first? (owner: TBD)
- What is the rollback policy? Which version stays, and how does a bad release stop being offered? (owner: TBD)
- Do the Windows and macOS jobs share one `latest.json` with the Linux job? The code shows only the Linux job merging entries. (owner: TBD)
- Add OS signatures to the Windows and macOS installers? (owner: TBD)
- Which Bun version do CI and the landing image use? CI uses `latest`. The image uses 1.4.4. `package.json` names 1.4.2. (owner: TBD)
- Who owns the Coolify deploy and its rollback? (owner: TBD)
- Does a post-release smoke test exist outside the repo? (owner: TBD)
