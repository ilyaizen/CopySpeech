---
title: Browser companion – overview
owner: TBD
sources:
  - browser-extension/**
  - browser-native-host/**
  - src-tauri/src/browser_bridge.rs
  - src-tauri/src/browser_registration.rs
  - src/lib/stores/playback-store.svelte.ts
  - src/routes/layout-startup.ts
  - src-tauri/src/clipboard/mod.rs
  - browser-native-host/install-linux.sh
verified: deb7653
status: current
---

# Browser companion

The browser companion lets a browser extension read web text aloud through the desktop app. The extension sends the selected text or an article to the app. The app speaks it and sends playback progress back. The extension highlights the current word on the page.

## What it does

- Reads the selection or the article from the current page – `browser-extension/src/worker.ts` `capture`, `browser-extension/src/content.ts`.
- Reads the text of a PDF tab in a reader view, with pdf.js injected only into PDF tabs – `browser-extension/src/pdf.ts`, `browser-extension/src/pdf-layout.ts`.
- Sends the text to the app and starts a reading – `start` frame, handled in `src-tauri/src/browser_bridge.rs` `start_browser_reading`.
- Shows playback progress and highlights the current word on the page – `state` frames, `content.ts` `present`.
- Forwards pause, resume, skip, seek, and stop from the page to the app – `control` frames.
- Lets the page claim a double-copy or hotkey reading, so it can show progress and controls – `trigger-started` frames, and a `trigger-claim` message between the page and the worker.
- Registers the native messaging host with Chromium browsers and Firefox on Windows – `src-tauri/src/browser_registration.rs`.

Terms follow the [glossary](../../glossary.md). The app-side speech path is in [playback](../playback/README.md). Triggers are in [trigger](../trigger/README.md).

## Components (C4 level 3)

```mermaid
flowchart LR
    subgraph page["Browser"]
        cs["Content script<br/>content.ts"]
        wk["Extension worker<br/>worker.ts"]
        px["PDF reader script<br/>pdf.ts, pdf-layout.ts"]
    end
    host["Native host<br/>browser-native-host"]
    subgraph app["Desktop app"]
        bridge["Browser bridge<br/>browser_bridge.rs"]
        synth["Speech path<br/>synthesis.rs"]
        store["Playback store<br/>playback-store.svelte.ts"]
    end
    clip["Clipboard and hotkey<br/>clipboard/mod.rs, hotkey.rs"]

    cs <-->|"runtime messages"| wk
    wk -->|"executeScript pdf.js, PDF tabs only"| px
    cs -->|"global reader hook"| px
    wk <-->|"native messaging, stdio"| host
    host <-->|"named pipe (Windows)<br/>Unix socket (Linux, macOS)"| bridge
    bridge -->|"speak_queued"| synth
    store -->|"browser_reading_progress, browser_reading_finished"| bridge
    bridge -->|"browser-reading, playback-seek-to, playback-pause"| store
    clip -->|"speak-request, trigger"| bridge
```

| Component        | Responsibility                                             | Code                                                                  |
| ---------------- | ---------------------------------------------------------- | --------------------------------------------------------------------- |
| Content script   | Reads page text, shows the highlight, sends claims         | `browser-extension/src/content.ts`                                    |
| Extension worker | Holds the native port, routes messages, sets the badge     | `browser-extension/src/worker.ts`                                     |
| Protocol types   | Frame and command shapes shared by the extension           | `browser-extension/src/protocol.ts`                                   |
| PDF reader       | Extracts PDF text with pdf.js and lays it out as blocks    | `browser-extension/src/pdf.ts`, `browser-extension/src/pdf-layout.ts` |
| Options page     | Stores the extension settings                              | `browser-extension/src/options.ts`                                    |
| Native host      | Relays stdio frames to the desktop bridge                  | `browser-native-host/src/main.rs`, `browser-native-host/src/lib.rs`   |
| Browser bridge   | Server, sessions, frame handling, progress ticker          | `src-tauri/src/browser_bridge.rs`                                     |
| Registration     | Writes separate Chromium and Firefox host registrations       | `src-tauri/src/browser_registration.rs`                               |
| Playback store   | Reports progress and finish, handles pause and seek events | `src/lib/stores/playback-store.svelte.ts`                             |

## Depends on / used by

- Uses: the speech path (`speak_queued`, `commands::speak_queued`), the sanitize, align, and paginate steps, the abort path, the clipboard watcher.
- Used by: the browser pages the extension runs in. Triggers from the clipboard and hotkey reach it through the bridge.

## Supported browsers

- Chrome: registration on Windows; manual install on Linux.
- Firefox 153 or later supports web pages. Windows registers the host automatically. Linux uses the install script.
- PDF reading: Chrome and Edge 128 or later.
- Windows registers detected Edge installations.

Platform details: [local setup](../../operations/local-setup.md) and [deployment](../../architecture/deployment.md).

## See also

[Data](data.md) · [Flows](flows.md) · [States](states.md)
