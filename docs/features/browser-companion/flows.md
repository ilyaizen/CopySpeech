---
title: Browser companion – flows
owner: TBD
sources:
  - browser-extension/src/worker.ts
  - browser-extension/src/content.ts
  - browser-native-host/src/main.rs
  - src-tauri/src/browser_bridge.rs
  - src-tauri/src/browser_registration.rs
  - src-tauri/src/clipboard/mod.rs
  - src/lib/stores/playback-store.svelte.ts
  - src/routes/layout-startup.ts
  - browser-native-host/install-linux.sh
verified: deb7653
status: current
---

# Browser companion – flows

## Install and register

1. Windows installed build: the app writes the host manifest and the registry key at startup. Debug builds skip this step – `src-tauri/src/browser_registration.rs`.
2. Linux: `browser-native-host/install-linux.sh` writes manifests for Chrome and Firefox, and creates symlinks where the browser config directories exist.
3. On Windows, Firefox uses a separate manifest. Detected Edge installations use the Chromium manifest.
5. macOS: the registration step does nothing.

## First run

1. On a fresh install (not an update), the worker opens the options page in a tab – `worker.ts` `onInstalled`.
2. The page lists Website access first. While no website is allowed, that section has a highlight and its Allow all websites button pulses. Both stop once one website is allowed. The pulse stops under reduced motion.
3. The Read aloud bubble and double-copy highlighting start on but work only on allowed websites. Turning either on with no website allowed asks for all-site access in the same click.

## Connect

```mermaid
sequenceDiagram
    participant W as Extension worker
    participant H as Native host
    participant B as Browser bridge
    W->>H: connectNative
    H->>B: open pipe or socket
    alt open fails
        H-->>W: error "Open CopySpeech"
    else open succeeds
        B->>B: add connection
        W->>H: hello (automatic)
        H->>B: hello
        B->>B: store automatic mode for this connection
    end
```

Code: `worker.ts` (connect), `browser-native-host/src/main.rs` `run`, `browser_bridge.rs` `serve_client`.

The desktop bridge sends no reply to `hello`. The worker keeps the port open during a reading or while automatic mode is on.

## Read a selection or article

1. The user runs a command: action click, keyboard shortcut, context menu, or the Read aloud bubble.
2. The worker stops any reading that is running in that tab.
3. The worker runs the content script. The script reads the text and sets an anchor.
4. The worker sends `start`.
5. The bridge checks the frame and creates a session `browser-<request_id>`.
6. The bridge sends `accepted`, then starts the speech path (`speak_queued`).
7. The ticker sends `state` frames while playback runs. The content script highlights the current word.
8. When playback ends, the store calls `browser_reading_finished`. The bridge removes the session.

Code: `worker.ts` `capture`, `content.ts`, `browser_bridge.rs` `start_browser_reading`, `playback-store.svelte.ts`.

A `start` route times out after 15 seconds in the worker.

### Click to seek

1. The user clicks a word in the highlight.
2. The content script sends a seek request with an offset.
3. The worker forwards a `control` frame with `action: seek`.
4. The bridge sends `playback-seek-to` to the store.

Trigger readings drop seek requests.

## Read a PDF

A PDF's text is not in the DOM, so the reader view takes it from pdf.js.

1. The user runs the action or `Alt+Shift+T` on a PDF tab. The worker runs `capture` with the reader flag.
2. The worker asks each frame for a normal capture. The content script replies `{ empty: true, pdf: true }` when the document is a PDF and nothing is selected.
3. The worker injects `pdf.js` into the main frame. A failed injection is ignored here.
4. The worker asks the main frame for a reader capture. The content script calls the reader hook that `pdf.js` sets. No hook gives `Could not load the PDF reader.`
5. A `file:` tab gets its bytes from the worker through `pdf-bytes`. Other tabs fetch the PDF URL from the page.
6. The hook mounts the overlay at the start page. That page comes from `#page=N` in the URL, or page 1. The overlay shows a `Start at page` field and a Read button. The user can change the page.
7. `pdf.js` extracts pages in batches from the start page. A batch takes at least 3 pages and about 65,536 raw characters. `pdf-layout.ts` builds headings, paragraphs, and list items for each batch. It drops running headers, footers, and page numbers.
8. The hook takes a chunk: whole blocks from the cursor, at most 65,536 UTF-16 units. It returns the range and whether text follows. The content script captures that range.
9. The worker sends `start`. The reader view stays open.
10. When a chunk completes and text follows, the content script sends `read-pdf` with `next: true`. The worker runs `capture` with `next: true`. It skips the selection pass and asks the PDF document for the next chunk. Go to step 8.
11. Submitting the field (Enter or Read) sends `read-pdf` with `next: false`. The worker rebuilds from the field's page.

Click to seek works inside the current chunk only. A toolbar click with the reader open reads again from the top of the start page when the field holds that page. A different page rebuilds from that page.

Errors:

- No text from the start page onward gives `No selectable text from page N onward.` The overlay stays open.
- On a first open from page 1, no text gives `This PDF has no selectable text.` and no overlay.
- A block longer than one chunk gives `A paragraph in this PDF is too long to read.` The overlay stays open.
- Closing the overlay gives `The PDF reader view is closed.` to a pending chunk request.

A newer capture drops a PDF read that is still parsing.

Code: `worker.ts` `capture` and the `read-pdf` handler, `content.ts` `capturePdf` and its `completed` handler, `pdf.ts` `openReader` and `readFrom`, `pdf-layout.ts` `layoutPdf`.

### Close the reader view

1. The user clicks Close or presses Escape. The overlay is removed.
2. The content script sees its text leave the page and stops the reading.

## Double-copy or hotkey trigger

1. The clipboard watcher or hotkey starts a reading. The bridge creates a trigger session with the copied text.
2. The bridge waits up to 2 seconds for an automatic connection. It sends `trigger-started` to all connected companions with automatic mode on. If none connects, the bridge cancels the session.
3. The worker sends a `trigger` event to every frame of every permitted tab.
4. A content script whose live selection matches the raw text sends `trigger-claim`.
5. The worker checks the claim. It then relays `state` frames to the claimant only.

Code: `clipboard/mod.rs`, `browser_bridge.rs` `begin_trigger`, `spawn_trigger_announce`, `worker.ts` `announce`, `content.ts`.

> Inferred: with automatic mode on, every copy sends the copied text to every frame of every permitted tab. Frames that do not match drop it.

## Control from the browser

- `pause`, `resume`, `skip-back`, `skip-forward` emit the matching `playback-*` event to the app.
- `stop` aborts speech synthesis and closes the session as cancelled.
- A new `start` cancels the previous session.

Code: `browser_bridge.rs` control handler (`pause`, `resume`, `skip-*`, `stop`).

## Errors and reconnect

- Host cannot connect: the host sends `error "Open CopySpeech"` and exits. The worker sets the badge to `!` and releases the port.
- Invalid frame: the host sends an `error` frame and exits.
- Desktop app closes the connection: the host sends `error "CopySpeech disconnected"`. The bridge removes only that connection and its settings.
- `rejected` frame or a `state` error: the worker shows the error badge.
- Failure to deliver an `accepted` or `state` frame to the page: the worker sends `stop`.

There is no reconnect loop. A copy on a warm worker can restore the port without scanning tabs.
After an extension update, reload previously open pages to remove listeners from the old version.
 The worker reconnects on the next capture, on a copy event, when settings change, and at startup or install.

> Inferred: when the desktop app disconnects, sessions stay in the session map until a new start replaces them, the store finishes them, or a failure removes them.

## See also

[Data](data.md) · [States](states.md) · [README](README.md)
