---
title: Install and updates – states
owner: TBD
sources:
  - src/lib/components/update-checker.svelte
  - src/lib/stores/install-store.svelte.ts
  - src-tauri/src/commands/install.rs
  - src-tauri/src/main.rs
  - src-tauri/src/tray.rs
  - src/lib/components/engine/install-dialog.svelte
  - src/routes/+layout.svelte
  - src/routes/layout-startup.ts
verified: deb7653
status: current
---

# Install and updates – states

## Update checker

```mermaid
stateDiagram-v2
    [*] --> Idle
    Idle --> Checking: mount with checks on, or manual click
    Idle --> Disabled: checks off
    Checking --> UpToDate: no newer version
    Checking --> Available: newer version found
    Checking --> Error: request fails
    UpToDate --> Checking: manual click
    Available --> Downloading: install clicked
    Downloading --> Relaunching: install done
    Downloading --> Error: download or signature fails
    Error --> Checking: manual click
    Relaunching --> [*]
```

| State       | Meaning                                | Shown as                       |
| ----------- | -------------------------------------- | ------------------------------ |
| Idle        | No check yet                           | Nothing                        |
| Disabled    | Setting `update_checks_enabled` is off | Nothing                        |
| Checking    | Request in flight                      | Checking text                  |
| UpToDate    | No newer version                       | "Up to date" for 3 seconds     |
| Available   | Newer version found                    | Version and install button     |
| Downloading | Installer downloads, with progress     | Progress text                  |
| Error       | Network, signature, or unknown failure | Message from the error mapping |
| Relaunching | Install done, app restarts             | Nothing                        |

The backend trigger `trigger_update_check` is registered, but nothing calls it. The checker never enters Checking from that event.

## Engine install

| State         | Meaning                                                    |
| ------------- | ---------------------------------------------------------- |
| Not installed | `engine_status` reports missing files                      |
| Installing    | Install script runs. Output arrives as `install-progress`. |
| Installed     | Script finished with success                               |
| Failed        | Script exited with an error                                |
| Uninstalling  | Uninstall script runs                                      |

## Implicit machines

Static reading at c42b01a. The sections above were marked verified at deb7653 and are not re-verified here. Full catalog: [implicit state machines](../implicit-state-machines.md).

### Engine install and uninstall

#### CF-18 Run and voice settlement

Status: undocumented.
Initial state: No run.
Transitions:

- Start [engine idle] -> running, initialize listener.
- STEP/DONE/ERROR voice markers -> installing/done/failed.
- Terminal event -> finalizes unresolved voices by exit zero; launch failure -> −1.
- Listener failure -> resets started, not running.
- Single retry -> marks pending without fresh start; invocation failure -> only reports, can leave pending.

Effects: No per-voice or listener state in docs.
Reset and error: Listener failure resets started only; invocation failure can leave pending.
Code: `src/lib/stores/install-store.svelte.ts:26-136`; `src/lib/components/engine/install-dialog.svelte:159-174`.
Docs: `docs/features/install-and-updates/states.md § Engine install`.

### Startup, window lifetime and exit

#### DT-02 IPC publication barrier

Status: undocumented.
Initial state: No windows.
Transitions:

- Setup [config sampled before migration] -> managed services and tray -> configured windows -> hooks and visibility -> prewarm thread -> control server start -> clipboard listener thread -> playback listeners.
- Window build errors -> propagate; hotkey and bridge failures -> log and continue.

Effects: No JS-ready acknowledgement in this sequence.
Reset and error: Window build errors propagate; hotkey/bridge failures log and continue.
Code: `src-tauri/src/main.rs:88-119`; `src-tauri/src/main.rs:130-191`; `src-tauri/src/main.rs:193-242`; `src-tauri/src/main.rs:364-366`.
Docs: `docs/architecture/c4-containers.md:70-72` (container responsibilities only; creation and listener ordering absent).

#### DT-03 Second launch and reopen

Status: undocumented.
Initial state: Primary running.
Transitions:

- Plugin callback [any args, cwd ignored] or Reopen [macOS] -> recover tray on Mac, unminimize/show/focus main and emit open-play.
- Listener [outside Play/onboarding and no unsaved changes] -> Play; otherwise -> preserve route.
- Missing window or failed emit -> no retry until another activation.

Effects: Reopen reuses main-window show/focus; DT-04 owns visibility.
Reset and error: Missing window/failed emit has no retry until another activation.
Code: `src-tauri/src/main.rs:250-254`; `src-tauri/src/main.rs:371-376`; `src-tauri/src/tray.rs:425-435`; `src/routes/layout-startup.ts:28-36`.
Docs: `docs/architecture/c4-containers.md:70-71` (no activation protocol).
Note: Secondary for main-window visibility; DT-04 is canonical.

#### DT-04 Main window lifetime

Status: undocumented.
Initial state: Unpresented.
Transitions:

- Setup [existing config AND start minimized AND tray available] -> hidden, else -> shown.
- CloseRequested -> prevent default; [explicit `CloseBehavior::MinimizeToTray` and tray available] -> hide, else -> exit even with HUD.
- Show -> reverses hide; native failures -> ignored.
- Missing tray -> forces visible fallback.

Effects: Tray availability precondition is IN-11's transaction; no visibility truth table in docs.
Reset and error: Native failures ignored; missing tray forces visible fallback.
Code: `src-tauri/src/main.rs:161-191`; `src-tauri/src/tray.rs:139-145`; `src-tauri/src/tray.rs:403-419`; `src-tauri/src/tray.rs:425-475`.
Docs: `docs/architecture/c4-containers.md:70-71`.
Note: Secondary for tray availability (IN-11 (catalog only) canonical); DT-04 canonical for window visibility; DT-03 maps here.

#### DT-06 Layout readiness

Status: undocumented.
Initial state: Unmounted.
Transitions:

- Mount [web] -> bypass; [HUD label on wrong path] -> replace route; HUD -> skips main setup.
- Main -> subscribes open-play -> sync config -> probe config existence [missing and alive] -> request onboarding; then history and queued speech listeners.
- Config probe and speak-listener errors -> logged, an open-play `listen` rejection is not caught there; destroy -> marks dead, removes subscriptions including late arrivals.

Effects: Not an atomic ready flag.
Reset and error: Destroy marks dead and removes subscriptions including late arrivals.
Code: `src/routes/+layout.svelte:38-61`; `src/routes/+layout.svelte:117-145`; `src/routes/layout-startup.ts:15-87`.
Docs: `docs/architecture/c4-containers.md:70-71` (page list lacks partial readiness and teardown).

## See also

[Flows](flows.md) · [Data](data.md) · [README](README.md)
