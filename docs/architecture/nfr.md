---
title: Architecture – Non-functional requirements
owner: TBD
sources:
  - README.md
  - src-tauri/src/control_server.rs
  - src-tauri/src/browser_bridge.rs
  - src-tauri/src/main.rs
  - src-tauri/src/clipboard/**
  - src-tauri/src/config/**
  - src-tauri/src/logging.rs
  - src-tauri/src/tts/local_daemon.rs
  - src-tauri/src/commands/tts/synthesis.rs
  - src-tauri/src/commands/install.rs
  - src-tauri/src/audio_duck.rs
  - src-tauri/tauri.conf.json
  - browser-native-host/src/lib.rs
  - scripts/install-extra-engines.ps1
  - src/lib/locales/*.json
verified: deb7653
status: draft
---

# Non-functional requirements

Every target needs a source: a decision, a contract, or a person. This page lists code limits as current facts. Targets stay `TBD (owner: TBD)` until a source gives one.

## Targets

| Area                            | Target                  | Measured by                                                                                 | Source                                                                         | Current                                                                                                                      |
| ------------------------------- | ----------------------- | ------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------- |
| Time to first audio (TTFA)      | TBD (owner: TBD)        | Logged per streamed request as `TTFA <n>ms` (`src-tauri/src/commands/tts/synthesis.rs:644`) | `README.md`, Roadmap: lower TTFA, no number                                    | Logged only. Code and README hold no target.                                                                                 |
| Memory footprint (RAM and VRAM) | TBD (owner: TBD)        | TBD (owner: TBD)                                                                            | `README.md`, Roadmap: smaller footprint, no number                             | Engine daemons stop after 600 s idle (`src-tauri/src/tts/local_daemon.rs:366`).                                              |
| Double-copy window              | 1500 ms (`README.md:9`) | Clipboard change timing (`src-tauri/src/clipboard/mod.rs:252`)                              | `README.md:9`, `src-tauri/src/config/mod.rs:218`                               | Default 1500 ms. Validation requires at least 100 ms (`src-tauri/src/config/trigger.rs:28`).                                 |
| Clipboard polling interval      | TBD (owner: TBD)        | TBD (owner: TBD)                                                                            | `src-tauri/src/clipboard/macos.rs:21`, `src-tauri/src/clipboard/wayland.rs:26` | macOS 250 ms. Wayland fallback 1000 ms.                                                                                      |
| Availability (SLO)              | TBD (owner: TBD)        | TBD (owner: TBD)                                                                            | None                                                                           | The desktop app has no hosted service in this repository. The landing page is static.                                        |
| Backups (RPO and RTO)           | TBD (owner: TBD)        | TBD (owner: TBD)                                                                            | None                                                                           | No backup code in `src-tauri/src` or `src`. Data stays in local files.                                                       |
| Data retention                  | TBD (owner: TBD)        | TBD (owner: TBD)                                                                            | None                                                                           | History is off by default (`src-tauri/src/config/output.rs:119`). When on, it keeps the latest 15 entries (`output.rs:122`). |
| Update integrity                | TBD (owner: TBD)        | TBD (owner: TBD)                                                                            | `src-tauri/tauri.conf.json`, `plugins.updater.pubkey`                          | Updates check a signature against the public key in the same file.                                                           |
| Localization                    | TBD (owner: TBD)        | TBD (owner: TBD)                                                                            | `README.md`, Features: 9 languages                                             | Nine UI locales in `src/lib/locales/`.                                                                                       |
| Security                        | TBD (owner: TBD)        | TBD (owner: TBD)                                                                            | Private notes at `docs_internal/security/`, not tracked in this repository     | Not stated in this document.                                                                                                 |

## Current code limits

These values come from code. They are not targets.

| Limit                           | Value                                                            | Source                                                                        |
| ------------------------------- | ---------------------------------------------------------------- | ----------------------------------------------------------------------------- |
| Control request body            | 200 000 bytes                                                    | `src-tauri/src/control_server.rs:15` (`MAX_BODY_BYTES`)                       |
| Control read timeout            | 5 s                                                              | `src-tauri/src/control_server.rs:16` (`READ_TIMEOUT`)                         |
| Blocking speak wait             | 600 s, then the server answers anyway                            | `src-tauri/src/control_server.rs:20` (`SPEAK_WAIT_TIMEOUT_SECS`)              |
| Seek step                       | Up to 60 s in either direction                                   | `src-tauri/src/control_server.rs:68` (`MAX_SEEK_DELTA_MS`)                    |
| Stop settle wait                | 2 s                                                              | `src-tauri/src/control_server.rs:606` (`STOP_SETTLE_TIMEOUT`)                 |
| Blocking speak waits            | One at a time                                                    | `src-tauri/src/control_server.rs:98` (`start`, `wait_lock`)                   |
| Native messaging frame          | 256 KiB                                                          | `browser-native-host/src/lib.rs:4` (`MAX_FRAME`)                              |
| Max text length                 | 100 000 characters by default. Validation requires at least 100. | `src-tauri/src/config/trigger.rs:20-22`, `src-tauri/src/clipboard/mod.rs:171` |
| Engine daemon idle timeout      | 600 s                                                            | `src-tauri/src/tts/local_daemon.rs:366` (`DEFAULT_IDLE_TIMEOUT_SECS`)         |
| Speech cache budget             | 256 MiB. The oldest files go first.                              | `src-tauri/src/commands/tts/synthesis.rs:860` (`SPEECH_CACHE_BUDGET_BYTES`)   |
| Log rotation                    | Daily or at 10 MiB, whichever comes first. Five log files kept.  | `src-tauri/src/logging.rs:42`                                                 |
| Windows engine download timeout | 900 s                                                            | `scripts/install-extra-engines.ps1:199` (`$downloadTimeoutSec`)               |
| History auto-delete default     | Keep the latest 15 entries                                       | `src-tauri/src/config/output.rs:122`                                          |

## Open questions

- Which TTFA target applies to the next release, and on which test machine? (owner: TBD)
- What RAM and VRAM targets apply, and on which hardware? (owner: TBD)
- Is a 600 s daemon idle timeout right for low-VRAM machines? (owner: TBD)
- Is the default history limit of 15 entries right? (owner: TBD)
- Does the desktop app need an availability target? (owner: TBD)
- Does local JSON data need a backup or export path? (owner: TBD)
- Who owns the security targets, and where do they live? (owner: TBD)
- Which minimum operating system versions does the project support? (owner: TBD)

Next: [containers](c4-containers.md), [deployment](deployment.md).
