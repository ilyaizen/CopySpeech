---
title: Browser companion – data
owner: TBD
sources:
  - browser-extension/src/protocol.ts
  - browser-extension/src/worker.ts
  - browser-native-host/src/lib.rs
  - src-tauri/src/browser_bridge.rs
  - src-tauri/src/browser_registration.rs
  - src/lib/stores/playback-store.svelte.ts
verified: deb7653
status: current
---

# Browser companion – data

The companion has no database. It holds frames in memory and one manifest file on disk. Every frame is UTF-8 JSON with a 4-byte little-endian length prefix. The current protocol version is `v: 1`.

## Transport

| Leg                          | Transport                                                           | Code                                                   |
| ---------------------------- | ------------------------------------------------------------------- | ------------------------------------------------------ |
| Browser to host              | Native messaging over stdio. Each browser starts its own host.                | `browser-native-host/src/main.rs` `run`                |
| Host to app, Windows         | Named pipe `\\.\pipe\copyspeech-browser`                            | `src-tauri/src/browser_bridge.rs` `PIPE_NAME`          |
| Host to app, Linux and macOS | Unix socket in `XDG_RUNTIME_DIR`, with a fallback path under `/tmp` | `src-tauri/src/browser_bridge.rs` `bridge_socket_path` |
| Frame limit                  | 256 KiB per frame                                                   | `browser-native-host/src/lib.rs`, `browser_bridge.rs`  |

The desktop bridge accepts multiple browsers at once. Each browser has its own native host connection.

## Frames from the browser

| Frame     | Fields                                                | Code                  |
| --------- | ----------------------------------------------------- | --------------------- |
| `hello`   | `v`, `type`, `automatic`                              | `worker.ts`, `lib.rs` |
| `start`   | `v`, `request_id`, `text`                             | `worker.ts`, `lib.rs` |
| `control` | `v`, `reading_id` or `trigger_id`, `action`, `offset` | `worker.ts`, `lib.rs` |

Limits from `browser-native-host/src/lib.rs`:

- `request_id`: at most 128 ASCII characters.
- `text`: not blank, at most 65,536 UTF-16 units.
- `action`: `pause`, `resume`, `stop`, `skip-back`, `skip-forward`, or `seek`.
- `offset` for `seek`: at most 65,536.

## Frames from the app

| Frame             | Fields                                                                                         | When                                                                                           | Code                           |
| ----------------- | ---------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------- | ------------------------------ |
| `accepted`        | `request_id`, `reading_id`, `skip`, `seek`                                                     | A `start` was taken                                                                            | `browser_bridge.rs`            |
| `rejected`        | `request_id`, `reason`                                                                         | A `start` was refused                                                                          | `browser_bridge.rs`            |
| `state`           | `seq`, `status`, `word`, `word_available`, `word_degrade_reason`, `reading_id` or `trigger_id` | Progress changed, at a 50 ms tick                                                              | `browser_bridge.rs`            |
| `trigger-started` | `trigger_id`, `source`, `raw_text`                                                             | A double-copy or hotkey started a trigger, and a companion is connected with automatic mode on | `browser_bridge.rs`            |
| `error`           | `message`                                                                                      | Frame or connection error                                                                      | `browser_bridge.rs`, `main.rs` |

Status values are defined in `browser-extension/src/protocol.ts`.

> Inferred: `word_degrade_reason` has no reader in the extension. It is sent but not used.

## Sessions in the desktop app

`BrowserBridge` in `src-tauri/src/browser_bridge.rs` holds:

- `sessions`: one `BrowserSession` per reading or trigger, keyed by session id.
- `clients` holds each connection and its automatic highlighting setting.
- Status reports a connection while any client remains. Automatic highlighting is on if any client enables it.

Each session holds:

- The browser that requested the reading, or the browsers that opted in when a trigger started.
- Fragments and the spoken text, after sanitize and pagination.
- The raw text, used for trigger matching.
- Atomic counters for sequence, active fragment, position, status, cancellation, and delivery.

Session ids:

- Reading: `browser-<request_id>`.
- Trigger: the trigger id from the desktop app.

## Messages inside the extension

The extension defines a `CopyCommand` union in `browser-extension/src/protocol.ts`. Content scripts and the worker exchange these messages through runtime messaging. Content messages include a `documentToken`. The worker checks it against the tab and frame before it acts.

PDF reading adds two parts to this set:

- `pdf-bytes`, from a `file:` PDF tab to the worker. The worker replies `{ data }` with the base64 bytes. It refuses any sender that is not a `file:` tab with site access, and replies `{ error }`.
- `read-pdf` with `next: boolean`, from the PDF's top frame to the worker. `next: false` asks for the reader view's start-page form. `next: true` asks for the next chunk after a completed one. The worker accepts it only from frame 0 with a tab id and a document id.
- The `capture` command carries an optional `next: true` for a chunk. The worker reads it only on a reader capture.
- The `capture` reply carries `pdf: true` when the document is a PDF. The worker reads it only on a reader capture with nothing selected. It then injects `pdf.js`.

Code: `protocol.ts`, `worker.ts` `localPdfBase64`, `content.ts` `capture` handler.

## Stored settings

The extension stores these keys in `chrome.storage.local`:

- `automatic`
- `selectionBubble`
- `showPanel`
- `captionAnimation`

Code: `browser-extension/src/options.ts`, `content.ts`, `worker.ts`.

## Registration manifest

On Windows, the installed app registers two manifests under the current user account.
Both use `stdio` and point to the bundled native host.

- Chromium uses `com.copyspeech.browser.json` with `allowed_origins`.
- Firefox uses `com.copyspeech.browser.firefox.json` with `allowed_extensions`.
  The default value of `HKCU\Software\Mozilla\NativeMessagingHosts\com.copyspeech.browser` points to this file.

See `register_for_platform` and `register_firefox` in `src-tauri/src/browser_registration.rs`.

On Linux, `browser-native-host/install-linux.sh` writes manifests for Chrome and Firefox.

## See also

[Flows](flows.md) · [States](states.md) · [README](README.md)
