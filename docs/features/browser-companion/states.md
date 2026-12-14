---
title: Browser companion – states
owner: TBD
sources:
  - browser-extension/src/worker.ts
  - browser-extension/src/content.ts
  - browser-extension/src/protocol.ts
  - src-tauri/src/browser_bridge.rs
verified: deb7653
status: current
---

# Browser companion – states

The companion has three state machines: the port in the extension worker, the session in the desktop app, and the highlight on the page.

## Port (extension worker)

```mermaid
stateDiagram-v2
    [*] --> Disconnected
    Disconnected --> Connected: connectNative succeeds
    Connected --> Automatic: hello sent with automatic on
    Automatic --> Disconnected: automatic off, no reading active
    Connected --> Disconnected: release or host exit
    Automatic --> Disconnected: release or host exit
    Disconnected --> Error: host reports error
    Error --> Disconnected: next capture or wake
```

| State        | Meaning                                                     |
| ------------ | ----------------------------------------------------------- |
| Disconnected | No native port.                                             |
| Connected    | Port open. Each reading uses the port and then releases it. |
| Automatic    | Port open and kept. The desktop app sends trigger events.   |
| Error        | The badge shows `!`. The next capture or wake clears it.    |

> Inferred: with automatic mode off, the port closes after each reading.

## Session (desktop app)

```mermaid
stateDiagram-v2
    [*] --> Pending: start or trigger
    Pending --> Accepted: accepted sent
    Pending --> Rejected: rejected sent
    Accepted --> Playing: speech starts
    Playing --> Finished: playback ends
    Playing --> Cancelled: stop or new start
    Accepted --> Error: speak_queued fails
    Playing --> Error: speech fails
    Finished --> [*]
    Cancelled --> [*]
    Error --> [*]
    Rejected --> [*]
```

| State     | Meaning                                   | Code                                        |
| --------- | ----------------------------------------- | ------------------------------------------- |
| Pending   | Session exists. `accepted` not yet sent.  | `browser_bridge.rs`                         |
| Accepted  | The app took the text.                    | `browser_bridge.rs` `start_browser_reading` |
| Playing   | Speech runs. The ticker reports progress. | `browser_bridge.rs` ticker                  |
| Finished  | `browser_reading_finished` removed it.    | `browser_bridge.rs` `finish_session`        |
| Cancelled | `stop` or a new start replaced it.        | `browser_bridge.rs`                         |
| Error     | Speech failed before audio was delivered. | `browser_bridge.rs`                         |

## Highlight (page)

- The highlight follows the `state` frames.
- A trigger highlight starts only after a `trigger-claim` is accepted.
- The highlight clears when the session ends, the page is left, or the reader view closes.

## PDF reader view (page)

| State   | Meaning                                                                                                                    | Code                      |
| ------- | -------------------------------------------------------------------------------------------------------------------------- | ------------------------- |
| Idle    | No reader view on the page.                                                                                                | –                         |
| Parsing | pdf.js reads the bytes. No overlay yet. A newer capture drops this read.                                                   | `pdf.ts` `openReader`     |
| Open    | The overlay shows the text and a start-page field. It stays until Close or Escape. A chunk reads and highlights its words. | `pdf.ts` `mount`          |
| Failed  | An error shows in the badge. No overlay opens on a first open from page 1. An open overlay stays open.                     | `content.ts` `capturePdf` |

Closing the overlay removes its text from the page. That ends the reading, as for any highlight whose text leaves the page. A chunk that completes with text left hands over to the next chunk while the overlay stays open.

## See also

[Flows](flows.md) · [Data](data.md) · [README](README.md)
