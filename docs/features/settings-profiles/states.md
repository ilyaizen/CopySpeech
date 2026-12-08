---
title: Settings and profiles – states
owner: TBD
sources:
  - src-tauri/src/config/mod.rs
  - src-tauri/src/commands/config.rs
  - src-tauri/src/commands/tts/profiles.rs
  - src/routes/voices/+page.svelte
  - src/lib/components/settings-page.svelte
verified: deb7653
status: current
---

# Settings and profiles – states

The config has no formal state machine. The states below describe the page copy and the saved file.

## Config states

```mermaid
stateDiagram-v2
    [*] --> Defaults: no config.json
    [*] --> Loaded: config.json parsed
    Defaults --> Loaded: first save
    Loaded --> Dirty: user edits page copy
    Dirty --> Loaded: save succeeds
    Dirty --> Loaded: cancel changes
    Loaded --> Defaults: reset_config
    Dirty --> Defaults: reset_config
```

| State    | Meaning                                      | Where it lives           |
| -------- | -------------------------------------------- | ------------------------ |
| Defaults | No file, or reset. Built-in values are used. | Memory only              |
| Loaded   | Memory and file match.                       | Memory and `config.json` |
| Dirty    | Page copy differs from memory.               | Page-local `$state`      |

> Inferred: cancelling changes on the Voices page resets only the page copy. It does not revert a profile that the profile manager already switched.

## Profile selection

- Active profile id changes only through `set_active_profile` or a successful `set_config`.
- An unknown id is rejected.
- A switch that fails to save leaves the in-memory id changed. The file keeps the old id. See [Flows](flows.md).

## See also

[Data](data.md) · [Flows](flows.md) · [README](README.md)
