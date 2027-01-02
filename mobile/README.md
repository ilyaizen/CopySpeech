# CopySpeech for Android (mobile)

A Capacitor 8 shell around a slim Svelte 5 app that reads text aloud on device
with Kale TTS. Entry points:

- **CopySpeech** in Android's text selection toolbar (`ACTION_PROCESS_TEXT`,
  `text/plain`): opens the app and starts speaking the selected text at once.
  CopySpeech is also in the Android share sheet for plain text (`ACTION_SEND`):
  sharing text from another app opens it as a reading.
- **Launcher screen**: paste or type text (Clear empties the box, Paste reads the
  clipboard into it), pick one of Kale's 10 voices (default Kenzie), set speed
  (0.5–2.0×, default 1.0×), Play or Stop. A Recent list keeps the last 20
  readings on the device; tap one to put it back in the box, or Clear list.
- **Settings** (Settings button on the launcher): Theme (System, Light or Dark; System
  follows the device), reading text size (Small, Medium, Large, Extra large), live
  captions on or off, the caption style (Fill, Underline, Color) and a Notification
  settings button that opens Android's notification settings for CopySpeech. Hardware
  Back closes the settings screen and returns to the launcher.

The reading continues from the notification when you leave the app. One reading
runs at a time; a new selection replaces the current one. Kale speaks English only: text with no Latin letters shows "Kale speaks English only."
instead of speaking. Voice and speed persist in `localStorage`.

The reading screen highlights the word being spoken. Kale gives no word timings,
so the highlight is an estimate from each sentence's audio length and word length;
it follows pause, resume and speed, and long text scrolls to the active word.

There is no INTERNET permission: the model, voices, G2P front-end data, the Kale
JS API, and onnxruntime-web are all packaged in the APK.

## Layout

- `src/` – Svelte 5 app: `LauncherScreen.svelte`, `ReadingScreen.svelte`,
  `lib/components/SettingsScreen.svelte` (theme, text size, captions, caption style,
  notification settings, About),
  `lib/text-gate.ts`, `lib/settings.ts`, `lib/theme.ts` (resolves and applies the
  light or dark theme), `lib/native-theme.ts` (sends the theme background and icon
  colour to `ThemePlugin.java`, which paints the strips behind the Android system
  bars), `lib/history.ts` (the Recent list in `localStorage`),
  `lib/clipboard.ts` (the Paste button, through `ClipboardPlugin.java`),
  `lib/reading-controller.ts`,
  `lib/captions.ts` (estimated word timing for the live highlight),
  `lib/kale-engine.ts`, `lib/playback/` (native bridge + browser dev fallback).
- `scripts/fetch-kale.mjs` – downloads Kale TTS assets pinned to one
  `KaleComputer/kale-tts-1-nano` commit into `.kale-assets/`, verifies each
  file (upstream `SHA256SUMS` for the model, tokenizer and voices; recorded
  checksums for the JS API and front-end files), ensures the int8 model is in
  ORT format (reusing the cached `.ort` when its SHA-256 matches, otherwise
  converting the verified `.onnx`), patches `voices.json` so `graphs.int8`
  points at the `.ort`, then copies the assets into `public/kale/` for the web
  build, packaging only the `.ort`.
- `scripts/convert-ort.py` – converts the Kale int8 ONNX model to ONNX
  Runtime's ORT format with Python `onnxruntime==1.31.1` (matching the
  `onnxruntime-web` pin) and `ORT_ENABLE_ALL`.
- `scripts/sync-ort.mjs` – copies the onnxruntime-web wasm runtime into
  `public/ort/`.
- `scripts/generate-icons.py` – regenerates the Android launcher icons, adaptive
  foreground, and splash screens from `../src-tauri/icons/icon.png`.
- `android/` – generated Capacitor Android project plus the Java pieces:
  `ProcessTextActivity` (CopySpeech), `MainActivity` (share target, Back keeps an
  active reading alive), `CopySpeechPlaybackPlugin`, `ClipboardPlugin` (Paste),
  `PlaybackService` (Media3 `MediaSessionService` + ExoPlayer),
  `PlaybackNotificationProvider`, `ThemePlugin`.

## Build

Host prerequisites: Bun, JDK 21 (or set `JAVA_HOME`), Android SDK with
platform 36 and build-tools 36.0.0, `android/local.properties` containing
`sdk.dir=/path/to/android-sdk`, and Python 3 with `onnxruntime==1.31.1` to
convert the int8 model to ORT format the first time. Set up the converter venv
from the repository root (or set `COPYSPEECH_ORT_PYTHON` to a Python that has
`onnxruntime==1.31.1`):

```sh
python3 -m venv mobile/.kale-assets/ort-venv && mobile/.kale-assets/ort-venv/bin/pip install onnxruntime==1.31.1
```

`bun run build` fetches and verifies the pinned Kale assets, converts the
verified int8 ONNX to ORT (reusing `.kale-assets/models/kale-tts-1-nano/kale-tts-1-nano.ort`
when present), patches `voices.json` so `graphs.int8` names the `.ort`, and
packages only the `.ort` (never the `.onnx`) in `public/kale/`. The `.ort`
format is tied to `onnxruntime-web`'s version: when `onnxruntime-web` is
upgraded, delete the cached `.ort` and its `.converted.json` stamp and update
the ONNX Runtime pin in `convert-ort.py` / `fetch-kale.mjs` to match. ORT
serialization order is not byte-stable, so fresh conversions are validated by
size, `ORTM` magic, and an onnxruntime load/signature check; only the
originally tested artifact matches the pinned SHA-256.

```sh
bun install
bun run build        # fetch/verify Kale assets, convert model to ORT, copy ort, vite build
bun run test         # vitest unit tests
bun run android:sync # build + cap sync android
bun run android:apk  # sync + gradle assembleDebug
```

The debug APK lands at
`android/app/build/outputs/apk/debug/app-debug.apk` (~33.9 MB). The Android
selection-toolbar entry is named **CopySpeech**.

The browser build (`bun run dev` or `bun run preview`) runs the real Kale engine
with a `<audio>` playback fallback; the Android build uses the native Media3
player (`CopySpeechPlayback`).

## App identity

- `appId` / `applicationId`: `com.copyspeech.tts`
- app name: `CopySpeech`
- `minSdk 24`, `targetSdk 36`, `compileSdk 36`
- permissions: `POST_NOTIFICATIONS`, `FOREGROUND_SERVICE`,
  `FOREGROUND_SERVICE_MEDIA_PLAYBACK`, `WAKE_LOCK` (no `INTERNET`)
