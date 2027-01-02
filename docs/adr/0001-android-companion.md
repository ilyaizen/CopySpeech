# ADR-0001: Android app as a Capacitor shell with Kale in the WebView

Status: Accepted for v1. Built; emulator QA passed and cold start measured on a Redmi 15C.

Decision: CopySpeech's Android app is a Capacitor 8.5.2 shell around a small Svelte UI. The official Kale JS API (`kale-tts.mjs`) runs a pre-converted ORT-format int8 model on onnxruntime-web inside the WebView, with all files bundled locally. The native side is Java: a `PROCESS_TEXT` activity labelled "CopySpeech" (with its own task affinity), a Media3 `MediaSessionService` for playback and its notification, a second foreground service (`SynthesisHoldService`) that keeps the process foreground and awake while the WebView synthesizes, and Capacitor plugins that bridge JS to the services and the clipboard. Kale is the only engine. v1 has the selection action, the Android share sheet for plain text, and a launcher screen (paste or type, recent readings, voice, speed, Play). Double-copy, HUD, profiles, effects, cloud engines and the other local engines are out of scope.

Considered options:

- Tauri 2 Android port: rejected. `src-tauri/src/main.rs` is wired to desktop-only modules (tray, HUD, clipboard watcher, hotkey, autostart). It would need heavy cfg-gating and still needs native Android code for the selection intent and playback.
- Fully native Android app: rejected. Kale's G2P front end is JavaScript, so a native app would still need a JS engine.
- Cloud companion (earlier proposal): replaced when the owner chose on-device Kale over cloud engines.

Consequences:

- No INTERNET permission and no ACCESS_NETWORK_STATE. The app contains no network code.
- Voice and speed are stored only on the device, with the settings screen's Theme (System, Light or Dark), reading text size (Small, Medium, Large or Extra large), live captions on or off and caption style (Fill, Underline or Color). The Recent list keeps the last 20 readings in `localStorage` on the device. Nothing is sent over the network.
- Entry points: the selection toolbar (`ACTION_PROCESS_TEXT`, labelled **CopySpeech**) and the Android share sheet (`ACTION_SEND`, `text/plain`). Both deliver the text to `MainActivity`, which opens the app and starts a reading; a reading replaces any reading in progress. The launcher's Paste button reads the clipboard through `ClipboardPlugin` while the app is in front, which is the only time Android 10+ allows a clipboard read. A Notification settings button in Settings opens Android's notification settings for the app.
- The strips behind the Android status and navigation bars and the bar icons follow the app theme, even when it differs from the device theme: `ThemePlugin` paints the window decor background and sets the icon style, remembers the resolved theme, and `MainActivity` re-applies it after configuration changes, because Capacitor's `SystemBars` plugin resets both to the device theme there.
- Hardware Back: on the settings screen it returns to the launcher (the WebView answers first through `window.__copyspeechHandleBack`); on the launcher it leaves the app as before; while a reading is active it moves the app to the background and the reading continues.
- Kale's JS API fixes synthesis speed at 1.0. Speed is applied by the player (`setPlaybackSpeed`), which keeps pitch.
- Synthesis is eager: sentences are synthesized ahead of playback and each chunk file is deleted after it plays.
- Live word captions on the reading screen: the word being spoken is highlighted, in the chosen caption style (a filled pill by default, an underline, or coloured bold text). Kale returns no word timings, so the timing is an estimate: each sentence's audio duration is shared across its words by letter count. Text that Kale normalizes (numbers, abbreviations, terms) is not matched word by word; its time is spread over the raw words between the neighbouring matches. The highlight is driven by the native player's content position (`progressChanged`), so it holds on pause, resumes, is independent of speed, and clears on stop.
- Text is refused only when the majority of its letters are non-Latin ("Kale speaks English only."). Digits, emoji and punctuation are spoken. There is no fallback to another voice.
- The int8 model is pre-converted at build time to ORT format with Python onnxruntime 1.31.1, matched to the `onnxruntime-web` pin. The ORT format is tied to that version and must be regenerated when `onnxruntime-web` changes. `fetch-kale.mjs` converts the checksum-verified ONNX, patches `voices.json` so `graphs.int8` names the `.ort`, and packages only the `.ort`.
- Adopting the ORT model cut Android cold start on a Redmi 15C: median dispatch-to-playback start fell from 13.6 to 10.9 s (paired B−A median −2.6 s, n=3 pairs), session creation fell from 6.3 to 3.8 s, and the APK grew by about 2.4 MB (30.0 to 32.3 MiB).
- The launcher and splash background is navy gray `#344154` behind the teal mark, edge to edge and unmasked; neutral `#121212` read too dark on the Redmi 15C. `versionCode` is 3.
- Notification text never carries the selected text. The playback notification, the lock-screen card and the hold notification ("Preparing speech") show constant text, and the playback notification uses private visibility. The system media card has a Stop button. `PlaybackService` stays exported for media controls, but takes no custom start actions: the app's notification buttons go through a non-exported receiver.
- Known limits:
  - If the app is swiped away or its activity is destroyed, the reading is truncated to the sentences already synthesized, because synthesis runs in the WebView.
  - Synthesis runs on the WebView main thread, so cold start stalls the UI; on the Redmi 15C session creation is about 3.8 s with the ORT model (6.3 s with the ONNX model).
- Nothing in the desktop app depends on the Android package. The `mobile/` package holds the app and its generated `android/` project.
