---
title: CopySpeech documentation
owner: TBD
sources:
  - README.md
verified: deb7653
status: current
---

# CopySpeech documentation

CopySpeech reads clipboard text aloud. It is a cross-platform desktop app that runs one speech engine at a time. It works with local engines and cloud engines.

## Start here

- [Run it locally](operations/local-setup.md)
- [Glossary](glossary.md)
- [System context](architecture/c4-context.md) → [Containers](architecture/c4-containers.md)

## Features

| Feature                                                       | What it does                                                          |
| ------------------------------------------------------------- | --------------------------------------------------------------------- |
| [Trigger](features/trigger/README.md)                         | Starts a reading from double-copy, the global hotkey, or the tray.    |
| [Text preparation](features/text-preparation/README.md)       | Cleans, splits, and optionally rewrites text before speech.           |
| [Engines](features/engines/README.md)                         | Runs local and cloud speech engines and lists their voices.           |
| [Playback](features/playback/README.md)                       | Plays audio, controls it, and ducks other audio.                      |
| [Captions and HUD](features/captions-hud/README.md)           | Shows the status window and word-level captions.                      |
| [History and cache](features/history-cache/README.md)         | Keeps past readings and reuses saved audio.                           |
| [Settings and profiles](features/settings-profiles/README.md) | Stores settings and the voice profiles.                               |
| [Browser companion](features/browser-companion/README.md)     | Reads page text from a browser extension.                             |
| [External control](features/external-control/README.md)       | Lets scripts speak, stop, and read captions over a local HTTP server. |
| [Install and updates](features/install-and-updates/README.md) | Builds installers, checks for updates, and installs optional engines. |

## Operations

[Local setup](operations/local-setup.md) · [Config](operations/config.md) · [Deploy and rollback](operations/deploy-and-rollback.md)

## Architecture

[System context](architecture/c4-context.md) · [Containers](architecture/c4-containers.md) · [Deployment](architecture/deployment.md) · [Non-functional requirements](architecture/nfr.md)

Security notes are kept in the internal documentation. They are not part of this public set.

## Keeping this current

Every document lists the code it describes (`sources`) and the commit it was last checked at (`verified`). Run `/skill:architecture-docs check` to see what changed since, and `/skill:architecture-docs update` to bring it up to date.
