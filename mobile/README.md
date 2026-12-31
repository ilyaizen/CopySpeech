# CopySpeech for Android (mobile)

A Capacitor 8 shell around a slim Svelte 5 app that reads text aloud on device
with Kale TTS. Entry points:

- **Read aloud** in Android's text selection toolbar (`ACTION_PROCESS_TEXT`,
  `text/plain`): opens the app and starts speaking the selected text at once.
- **Launcher screen**: paste or type text, pick one of Kale's 10 voices (default
  Kenzie), set speed (0.5–2.0×, default 1.0×), Play or Stop.

The reading continues from the notification when you leave the app. One reading
runs at a time; a new selection replaces the current one. Kale speaks English
only: text with no Latin letters shows "Kale speaks English only." instead of
speaking. Voice and speed persist in `localStorage`.

There is no INTERNET permission: the model, voices, G2P front-end data, the Kale
JS API, and onnxruntime-web are all packaged in the APK.

## Layout

- `src/` – Svelte 5 app: `LauncherScreen.svelte`, `ReadingScreen.svelte`,
  `lib/text-gate.ts`, `lib/settings.ts`, `lib/reading-controller.ts`,
  `lib/kale-engine.ts`, `lib/playback/` (native bridge + browser dev fallback).
- `scripts/fetch-kale.mjs` – downloads Kale TTS assets pinned to one
  `KaleComputer/kale-tts-1-nano` commit into `.kale-assets/`, verifies each
  file (upstream `SHA256SUMS` for the model, tokenizer and voices; recorded
  checksums for the JS API and front-end files), then copies them into
  `public/kale/` for the web build.
- `scripts/sync-ort.mjs` – copies the onnxruntime-web wasm runtime into
  `public/ort/`.
- `scripts/generate-icons.py` – regenerates the Android launcher icons, adaptive
  foreground, and splash screens from `../src-tauri/icons/icon.png`.
- `android/` – generated Capacitor Android project plus the Kotlin/Java pieces:
  `ProcessTextActivity` (Read aloud), `MainActivity` (Back keeps an active
  reading alive), `CopySpeechPlaybackPlugin`, `PlaybackService` (Media3
  `MediaSessionService` + ExoPlayer), `PlaybackNotificationProvider`.

## Build

Host prerequisites: Bun, JDK 21 (or set `JAVA_HOME`), Android SDK with
platform 36 and build-tools 36.0.0, and `android/local.properties` containing
`sdk.dir=/path/to/android-sdk`.

```sh
bun install
bun run build        # fetch/verify Kale assets, copy ort, vite build
bun run test         # vitest unit tests
bun run android:sync # build + cap sync android
bun run android:apk  # sync + gradle assembleDebug
```

The debug APK lands at
`android/app/build/outputs/apk/debug/app-debug.apk`.

The browser build (`bun run dev` or `bun run preview`) runs the real Kale engine
with a `<audio>` playback fallback; the Android build uses the native Media3
player (`CopySpeechPlayback`).

## App identity

- `appId` / `applicationId`: `com.copyspeech.tts`
- app name: `CopySpeech`
- `minSdk 24`, `targetSdk 36`, `compileSdk 36`
- permissions: `POST_NOTIFICATIONS`, `FOREGROUND_SERVICE`,
  `FOREGROUND_SERVICE_MEDIA_PLAYBACK`, `WAKE_LOCK` (no `INTERNET`)
