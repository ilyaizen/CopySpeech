---
title: Install and updates – states
owner: TBD
sources:
  - src/lib/components/update-checker.svelte
  - src/lib/stores/install-store.svelte.ts
  - src-tauri/src/commands/install.rs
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

## See also

[Flows](flows.md) · [Data](data.md) · [README](README.md)
