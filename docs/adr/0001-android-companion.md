# ADR-0001: Android app as a Capacitor shell with Kale in the WebView

Status: Accepted for v1. Built; on-device QA pending.

Decision: CopySpeech's Android app is a Capacitor 8.5.2 shell around a small Svelte UI. The official Kale JS API (`kale-tts.mjs`) runs the int8 ONNX model on onnxruntime-web inside the WebView, with all files bundled locally. The native side is Java: a `PROCESS_TEXT` activity labelled "Read aloud" (with its own task affinity), a Media3 `MediaSessionService` for playback and its notification, a second foreground service (`SynthesisHoldService`) that keeps the process foreground and awake while the WebView synthesizes, and a Capacitor plugin that bridges JS to the services. Kale is the only engine. v1 has the selection action and a launcher screen (paste or type, voice, speed, Play). Double-copy, HUD, captions, profiles, effects, cloud engines and the other local engines are out of scope.

Considered options:

- Tauri 2 Android port: rejected. `src-tauri/src/main.rs` is wired to desktop-only modules (tray, HUD, clipboard watcher, hotkey, autostart). It would need heavy cfg-gating and still needs native Android code for the selection intent and playback.
- Fully native Android app: rejected. Kale's G2P front end is JavaScript, so a native app would still need a JS engine.
- Cloud companion (earlier proposal): replaced when the owner chose on-device Kale over cloud engines.

Consequences:

- No INTERNET permission and no ACCESS_NETWORK_STATE. The app contains no network code.
- Voice and speed are stored only on the device.
- Kale's JS API fixes synthesis speed at 1.0. Speed is applied by the player (`setPlaybackSpeed`), which keeps pitch.
- Synthesis is eager: sentences are synthesized ahead of playback and each chunk file is deleted after it plays.
- Text is refused only when the majority of its letters are non-Latin ("Kale speaks English only."). Digits, emoji and punctuation are spoken. There is no fallback to another voice.
- Notification text never carries the selected text. The playback notification, the lock-screen card and the hold notification ("Preparing speech") show constant text, and the playback notification uses private visibility. The system media card has a Stop button. `PlaybackService` stays exported for media controls, but takes no custom start actions: the app's notification buttons go through a non-exported receiver.
- Known limits:
  - If the app is swiped away or its activity is destroyed, the reading is truncated to the sentences already synthesized, because synthesis runs in the WebView.
  - Synthesis runs on the WebView main thread, so cold start stalls the UI for about 3.5 s on the emulator. Not yet measured on a device.
- Nothing in the desktop app depends on the Android package. The `mobile/` package holds the app and its generated `android/` project.
