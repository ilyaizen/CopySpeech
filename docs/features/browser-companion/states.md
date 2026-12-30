---
title: Browser companion – states
owner: TBD
sources:
  - browser-extension/src/worker.ts
  - browser-extension/src/content.ts
  - browser-extension/src/protocol.ts
  - src-tauri/src/browser_bridge.rs
  - browser-extension/src/glide.ts
  - browser-extension/src/options.ts
  - browser-extension/src/relay.ts
  - browser-extension/src/selection-bubble.ts
  - browser-native-host/src/lib.rs
  - browser-native-host/src/main.rs
  - src-tauri/src/browser_registration.rs
  - src-tauri/src/main.rs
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

## Implicit machines

Static reading at c42b01a. The sections above were marked verified at deb7653 and are not re-verified here. Full catalog: [implicit state machines](../implicit-state-machines.md).

### Content reading and PDF reader

#### BR-06 Page caption paint and glide

Status: undocumented.
Initial state: Unpainted.
Transitions:

- Present -> creates glide with animation setting; show -> updates status dot, label and pause glyph.
- Wordless frame, missing glide/anchor, unmappable range or unchanged key -> holds last paint instead of teardown; new key -> follows scroll then paints.
- Glide paint [same key] -> repositions; [not animating, no prior mark/rect] -> settles instantly; else -> starts tween from prior rect, same-line travel or cross-line width-only morph.
- Disconnected range -> cancels tween; release -> cancels tween, removes mark and clears painted state; empty client rects -> remove the mark but still record the range as painted.

Effects: Reduced motion disables gliding; docs only say highlight follows state frames.
Reset and error: Release removes mark and painted state; empty rects remove only the mark; disconnected range cancels tween.
Code: `browser-extension/src/content.ts:466-499`; `browser-extension/src/glide.ts:30-80`; `browser-extension/src/glide.ts:121-158`; `browser-extension/src/glide.ts:171-249`; `browser-extension/src/glide.ts:86-108`; `browser-extension/src/content.ts:374-374`.
Docs: `docs/features/browser-companion/states.md § Highlight (page)`.

#### BR-07 Follow scroll

Status: undocumented.
Initial state: Idle.
Transitions:

- Present -> starts following anchor root, records nearest scrolling ancestor or window.
- Wheel, touch and navigation keys -> pause follow for 5 s; box scroll -> repositions mark.
- Follow word [not paused, 400 ms since last, nonzero rect, outside 0.15–0.82 band] -> scrolls port or window to 0.34 band, smooth unless reduced motion.
- Cleanup -> removes listeners and zeroes pause and last-follow marks.

Effects: Docs frame follow lacks scroll ownership.
Reset and error: Cleanup removes listeners and marks.
Code: `browser-extension/src/content.ts:177-250`; `browser-extension/src/content.ts:374-377`.
Docs: `docs/features/browser-companion/states.md § Highlight (page)`.

#### BR-08 Selection bubble

Status: undocumented.
Initial state: Disabled.
Transitions:

- Enabled -> installs selection, pointer, key, scroll, resize and pagehide listeners.
- Refresh [enabled, not dragging, non-collapsed nonblank noneditable selection with nonzero rect] -> creates or reuses pill clamped above selection else below.
- Pointerdown outside -> hides and starts drag; pointerup or cancel -> clears drag and refreshes; Escape -> hides.
- Disable -> removes listeners, clears drag and hides.
- Site access and stored setting -> gate enable; storage change -> reloads; dead extension context on click -> nothing sent; send failure -> `cleanup`.

Effects: Docs only note bubble starts on for allowed sites.
Reset and error: Disable removes listeners and hides; Escape hides.
Code: `browser-extension/src/selection-bubble.ts:12-135`; `browser-extension/src/content.ts:59-90`.
Docs: `docs/features/browser-companion/flows.md:31-31`.

### Relay, native host and bridge

#### BR-10 Page relay

Status: undocumented.
Initial state: Same-window same-origin page message.
Transitions:

- Ping [relay marker, valid id] -> replies success only when site allowed.
- Request -> requires site allowed and live extension context, posts relay to worker.
- Worker -> refuses missing tab or URL, checks has-site-access, validates GET/POST allowlist and body byte cap, forwards loopback control, returns reply.
- First pending relay -> starts 20 s keepalive tick; last -> clears it.
- Invalid or disallowed page message -> ignored without a reply; worker refusal or transport failure -> error response.

Effects: Docs reviewed baseline omits the page-to-worker relay and its pending counter.
Reset and error: Worker refusals and transport errors return error responses; last pending clears keepalive.
Code: `browser-extension/src/content.ts:673-731`; `browser-extension/src/relay.ts:60-147`; `browser-extension/src/worker.ts:326-368`.
Docs: none in reviewed baseline.

#### BR-11 Native host relay

Status: undocumented.
Initial state: Start.
Transitions:

- Endpoint from env or platform default; open channel [Windows pipe busy retries five times at 1 s] else write error frame and exit.
- Success -> takes second handle, spawns stdin and desktop threads.
- Stdin frame [client parse fails] -> sends browser error and ends thread; pipe write failure -> sends error; stdin EOF or read error -> sends browser closed.
- Desktop frame -> forwarded; desktop EOF or read error -> sends closed with reason.
- Main loop -> writes frames to stdout, terminal error frame then exit; stdout failure -> exits; frame length bounded.

Effects: Docs transport and error flow describe endpoint and exits, not thread ownership or retry.
Reset and error: Error/closed frames and exits as above.
Code: `browser-native-host/src/main.rs:237-270`; `browser-native-host/src/main.rs:305-437`; `browser-native-host/src/lib.rs:5-43`.
Docs: `docs/features/browser-companion/data.md:19-28`; `docs/features/browser-companion/data.md:53-53`; `docs/features/browser-companion/flows.md:136-137`.

#### BR-12 Bridge client registry

Status: undocumented.
Initial state: Empty registry.
Transitions:

- Connection accepted -> client registered with automatic false.
- Windows accept loop -> recreates next pipe before serving [creation failure logs and breaks loop]; connect failure -> logs and skips serve.
- Unix -> removes stale socket, binds listener and serves each stream.
- Hello -> sets per-client automatic and latches handshake seen, emits status.
- Status -> reports connected for any client and automatic for any true.
- Disconnect -> clears automatic, removes client and emits status.

Effects: Explicit trigger source enum belongs to session announce path, not registry.
Reset and error: Creation failure breaks accept loop; connect failure skips serve.
Code: `src-tauri/src/browser_bridge.rs:345-410`; `src-tauri/src/browser_bridge.rs:444-474`; `src-tauri/src/browser_bridge.rs:522-552`; `src-tauri/src/browser_bridge.rs:830-840`; `src-tauri/src/browser_bridge.rs:882-908`; `src-tauri/src/browser_bridge.rs:84-88`.
Docs: `docs/features/browser-companion/data.md:59-65` (clients and status aggregation without accept or hello transitions).

### Registration and options

#### BR-19 Companion registration and staging

Status: undocumented.
Initial state: Startup.
Transitions:

- `ensure registrations`.
- Staging -> recursively copies changed bundled or dev companion files; missing bundle -> returns destination; debug build -> stops after staging; missing bundled host -> skips.
- Platform register -> writes manifest only when changed and points per-browser registry on Windows [detected Chromium keys or default Chrome, separate Firefox manifest and key]; Linux -> copies transient AppImage host with executable mode then writes manifests for detected browsers; macOS -> writes Chromium manifests despite flow claiming no step.
- Manifest path -> strips extended-length prefix.

Effects: Docs describe generated manifests and install script, not idempotent write or host lookup branches.
Reset and error: Missing bundle/host skip; debug stops after staging.
Code: `src-tauri/src/browser_registration.rs:96-165`; `src-tauri/src/browser_registration.rs:369-419`; `src-tauri/src/browser_registration.rs:507-532`; `src-tauri/src/browser_registration.rs:636-694`; `src-tauri/src/main.rs:105-114`; `src-tauri/src/browser_registration.rs:54-72`.
Docs: `docs/features/browser-companion/data.md:103-114`; `docs/features/browser-companion/flows.md:25-25`.

#### BR-20 Extension options settings

Status: undocumented.
Initial state: Options mount.
Transitions:

- Refresh -> reads four default-on settings and origin list, toggles access highlight.
- Save -> writes storage; enabling site-bound setting with no sites requests all-site permission in gesture before apply; un-granted saves still store setting then throw.
- Site grant -> requires permission within gesture else changes nothing; remove origin -> then apply.
- Site form -> validates http(s) and rejects credentials.
- Apply -> posts settings to worker and throws on error; storage or permission changes -> refresh.
- Worker settings message only from options URL -> initializes automatic, content-script registration or unregistration and tab refresh; content script -> reloads panel, animation and bubble settings.

Effects: Docs list stored keys and first-run prompt only.
Reset and error: Un-granted save throws after storing; apply throws on error.
Code: `browser-extension/src/options.ts:13-118`; `browser-extension/src/worker.ts:400-405`; `browser-extension/src/worker.ts:538-587`; `browser-extension/src/content.ts:63-90`.
Docs: `docs/features/browser-companion/data.md:92-101`; `docs/features/browser-companion/flows.md:27-31`.

## See also

[Flows](flows.md) · [Data](data.md) · [README](README.md)
