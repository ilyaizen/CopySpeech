---
title: Settings and profiles – states
owner: TBD
sources:
  - src-tauri/src/config/mod.rs
  - src-tauri/src/commands/config.rs
  - src-tauri/src/commands/tts/profiles.rs
  - src/routes/voices/+page.svelte
  - src/lib/components/settings-page.svelte
  - src-tauri/src/commands/onboarding.rs
  - src/lib/components/effects-page.svelte
  - src/lib/components/engine/profile-manager.svelte
  - src/lib/effects-gate.ts
  - src/routes/+layout.svelte
  - src/routes/effects/+page.svelte
  - src/routes/layout-startup.ts
  - src/routes/onboarding/+page.svelte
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

## Implicit machines

Static reading at c42b01a. The sections above were marked verified at deb7653 and are not re-verified here. Full catalog: [implicit state machines](../implicit-state-machines.md).

### Profile selection and engine change

#### CF-07 Engine change and voice refresh

Status: undocumented.
Initial state: Selected profile.
Transitions:

- Change [valid index] -> reset options, apply local noncustom preset or for a non-local engine, replace a voice it does not list with its first voice or empty.
- Refresh [not busy for engine] -> replace list and clear error; failure -> retains list and records error.
- Background refresh -> suppresses toast; finally -> releases guard.

Effects: A change writes the profile and `tts.active_backend`; a foreground refresh shows a toast.
Reset and error: Failure retains list and records error; finally releases guard.
Code: `src/lib/components/engine/profile-manager.svelte:404-445`; `src/lib/components/engine/profile-manager.svelte:601-664`.
Docs: `docs/features/engines/data.md:90-110`; `docs/features/engines/data.md:135-150`.

### Import, effects editor and onboarding

#### CF-11 Effects editor and preview

Status: undocumented.
Initial state: Unresolved.
Transitions:

- Mount [both flags] -> editor; otherwise or lookup failure -> redirect home.
- Load -> active effect or none.
- Change [config] -> optimistic selection, profile enabled iff non-none, immediate full save; errors -> report without rollback.
- Preview [Tauri and idle] -> `speak_now`; finally -> unlock even on failure, not playback completion.

Effects: Playback gate can mask saved choice.
Reset and error: Lookup failure redirects home; errors report without rollback; unlock is on failure of the call, not playback completion.
Code: `src/routes/effects/+page.svelte:8-25`; `src/lib/components/effects-page.svelte:20-75`; `src/lib/effects-gate.ts:13-21`; `src/routes/+layout.svelte:149-159`.
Docs: `docs/operations/config.md:53-60` (writer listed, no preview lifecycle).

#### CF-14 First-run routing and probe

Status: undocumented.
Initial state: Startup.
Transitions:

- `config_exists` [false and alive] -> onboarding; IPC error -> logs.
- Status [existing] -> configured engine, else recommended; failure -> Kale fallback.
- Installer probe unknown -> disables primary; failure -> counts as absent, reprobe on mount.

Effects: Config existence decides routing; the installer probe gates only the primary button.
Reset and error: IPC error logs; status failure falls back to Kale; probe failure counts absent and reprobes on mount.
Code: `src/routes/layout-startup.ts:39-50`; `src-tauri/src/commands/onboarding.rs:77-105`; `src/routes/onboarding/+page.svelte:53-114`; `src/routes/onboarding/+page.svelte:360-364`.
Docs: `docs/operations/config.md:48-62`.

## See also

[Data](data.md) · [Flows](flows.md) · [README](README.md)
