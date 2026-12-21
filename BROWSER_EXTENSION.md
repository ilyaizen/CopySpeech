# Browser Extension

CopySpeech Companion is a Chromium and Firefox extension for reading a text selection aloud
without leaving the current page. It works with the running Windows desktop app
through native messaging and a local named pipe.

Chrome and Firefox can stay connected together. One reading plays at a time.
Only the browser that starts a page reading receives its progress and can control it.
Double-copy and hotkey readings send the selected text to every connected companion
with **Highlight when I double-copy** enabled.

## What it does

- Click the extension action, press `Alt+Shift+T`, or right-click the
  selection and choose **Read with CopySpeech** to read the current selection.
  Chrome applies the suggested shortcut only on a fresh install; change it at
  `chrome://extensions/shortcuts`.
- Hover the extension icon when it shows `!` for the reason a reading failed.
- Shows the selected passage and, when the engine supplies matching caption
  timings, follows the current word.
- Text that CopySpeech reads after a double-copy or its hotkey is highlighted
  too, on websites you allowed, when your current selection there is the text
  being read. Whitespace differences are ignored. A copy from another app, a
  cleared selection, or different text highlights nothing. Two tabs that hold
  the same selection both highlight. Turn this off with **Highlight when I
  double-copy** in the extension settings.
- Offers Pause, Resume, Stop, and 5-second back/forward skip controls in a
  playback box for both kinds of reading. The box is off by default; turn on
  **Show the playback box** in the extension settings.
- A reading started from the extension stops when the selected content
  changes, the page navigates, or the tab closes. A double-copy or hotkey
  reading only loses its highlight then and keeps playing.

Only ordinary, visible HTML text selections up to 65,536 UTF-16 units are
supported. Editors, shadow DOM, and browsers without CSS Custom Highlight
support are rejected. PDFs use the reader view instead; see
[PDF reading](#pdf-reading).

## PDF reading

On a PDF tab in Chrome or Edge 128 or later, the action or `Alt+Shift+T` opens
a reader view. The reader view is a full-page overlay that shows the PDF's text
as headings, paragraphs, and lists. CopySpeech reads it with the same word
highlight, follow-scroll, and click-to-seek as the article reader. Close the
view with its Close button or Escape. Closing it stops the reading.

- A PDF with no selectable text, such as a scan, shows "This PDF has no
  selectable text."
- The reader view has a **Start at page** field. It starts at the page in the
  URL (`#page=N`), or at page 1. The browser's PDF viewer does not tell
  extensions which page you see, so set the page in the field. Press Enter or
  **Read** to read from that page. Text before it is skipped.
- A long PDF reads in chunks. Each chunk holds whole paragraphs and at most
  65,536 UTF-16 units. When a chunk finishes, the next chunk starts. Stop,
  Close, or an error ends the reading.
- Click a word to seek inside the current chunk.
- With the reader view open, the action reads again from the top of the start
  page. If the field holds a different page, the view reads from that page.
- If no text exists from the start page onward, the view stays open so you can
  change the page. A paragraph too long for one chunk stops the reading with an
  error.
- Pages load in batches of at least three, so layout sees some context. A
  paragraph that crosses a batch boundary can split into two paragraphs. A final
  batch of one or two pages can keep running headers.
- A local `file://` PDF needs **Allow access to file URLs**, the same setting as
  local HTML files.
- Firefox does not support PDF reading. Its PDF viewer is privileged, so the
  extension cannot run the reader in it.
- The Read aloud bubble and double-copy highlighting do not work in the PDF
  viewer. They work on text you select in the reader view, on websites you
  allowed.

Local HTML and rendered Markdown files (for example, Markdown Viewer) also support
double-copy highlighting. Enable **Allow access to file URLs** on CopySpeech
Companion's details page in `chrome://extensions` or `edge://extensions`, then
reload the file tab. This browser-controlled permission is separate from saved
website grants and must be enabled for CopySpeech Companion, not just the Markdown
viewer. Highlighting still requires ordinary selectable HTML in the file tab.

## Architecture

`browser-extension/` captures the selection and owns the page UI.
`browser-native-host/` relays Chrome native-messaging frames to
`\\.\pipe\copyspeech-browser`. The desktop bridge starts a normal CopySpeech
reading and projects audible caption timings back to the original selection.

Word highlighting degrades per word and per fragment, never per reading. The
raw selection and the sanitized text are aligned word by word, so a word the
sanitizer rewrote maps to the source run it replaced and a word it invented
(`%` → "percent") maps to the punctuation it expanded. A fragment whose engine
sent no usable caption timings keeps the passage highlighted without a
current-word marker, while the fragments around it still follow the word.

## Chrome registration

Installed Windows builds register Chrome and detected Chromium browsers automatically. On launch, CopySpeech
writes `com.copyspeech.browser.json` next to its bundled
`copyspeech-browser-host.exe` and points
`HKCU\Software\Google\Chrome\NativeMessagingHosts\com.copyspeech.browser` at it.
Dev builds skip this step, so a repo registration is never overwritten.

The extension ID is `hojbmioeiccpgkpnpblkdbeegjkcccad`. The manifest pins it
with a `key` field, so the ID does not change with the folder.

Windows Tauri builds (`bun run tauri dev` and `bun run tauri build`) bundle
`browser-native-host/target/release/copyspeech-browser-host.exe`. Build it
first, or the Tauri build fails on the missing resource:

```
cargo build --release --manifest-path browser-native-host/Cargo.toml
```

The Windows release workflow runs this step before the Tauri build.

## Developer setup

Use these steps for an unpacked Chromium development build.

1. Build the native host from `browser-native-host/` and update
   `browser-native-host/com.copyspeech.browser.json` with its absolute `.exe`
   path. Dev builds do not write this registration for you.
2. Register that manifest for the matching unpacked Chrome extension ID.
3. Run `bun run build` in `browser-extension/`, then load
   `browser-extension/dist/` as an unpacked extension in Chrome or Edge.
4. Start CopySpeech, select ordinary page text, then use the action or shortcut.

### Firefox

Firefox 153 or later supports the document IDs used for injection and messaging.
Installed Windows builds register the Firefox host at launch. Debug builds skip registration.
On Linux, run `browser-native-host/install-linux.sh`.

1. Start the updated desktop app.
2. In Firefox, open `about:addons`. Select the gear, then **Install Add-on From File**.
3. Select the Mozilla-signed `.xpi` when available. Allow access to sites where you want automatic highlighting.

For local testing, run `bun install` and `bun run package:firefox` in `browser-extension/`.
Open `about:debugging#/runtime/this-firefox` and choose **Load Temporary Add-on**.
Select the ZIP in `web-ext-artifacts/`. Firefox removes temporary add-ons on restart.

### Sign an unlisted Firefox release

Use a new companion version in `browser-extension/manifest.json` and `browser-extension/package.json` for each Mozilla submission.
The build reads the Gecko ID from `browser-native-host/com.copyspeech.browser.firefox.json`. Keep it stable.

1. Configure Mozilla API credentials as `WEB_EXT_API_KEY` and `WEB_EXT_API_SECRET` in GitHub Actions secrets.
2. Run **Build Windows Installer** with **sign_firefox** enabled for the new companion version.
3. Check the signed XPI on the draft release before publication.

The signing step sends the bundle and a source archive to Mozilla for review.
Leave signing off for desktop-only builds. The workflow always validates the Firefox package.
For local signing, set the same environment variables. Run `bun run package:firefox` before `bun run sign:firefox` in `browser-extension/`.
