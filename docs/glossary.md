---
title: Glossary
owner: TBD
sources:
  - src-tauri/src/tts/**
  - src-tauri/src/emote.rs
  - src-tauri/src/post_process/**
  - src-tauri/src/commands/tts/**
verified: deb7653
status: current
---

# CopySpeech Glossary

CopySpeech reads clipboard text aloud. This is the project's single ubiquitous language: use these terms exactly in code, docs, issues, and discussion.

## Language

**Local engine**:
A TTS engine that runs on-device, installed as a uv-managed project under the engines directory (Kokoro, Kitten, Piper, Pocket, Qwen, tiny-voca, Kale TTS, NeuTTS Mini, Tontaube Flash).
_Avoid_: offline engine, on-device provider

**Cloud engine**:
A TTS engine backed by a hosted API and an API key (OpenAI, ElevenLabs, Fish, Cartesia, Google, Microsoft, xAI, Mistral).
_Avoid_: online engine, remote engine

**Qwen**:
The local Qwen3-TTS engine (`Qwen/Qwen3-TTS-12Hz-*`). Never refers to a cloud service; Alibaba's hosted TTS was rejected (ADR-0003).
_Avoid_: Qwen cloud, DashScope (except when discussing the rejected provider)

**Emote tags**:
Markup inside the spoken text that an engine interprets as delivery (laugh, pause, whisper) instead of reading aloud. Each engine has its own dialect; the syntax belongs to the engine, not to CopySpeech.
_Avoid_: speech tags, expressive markup (as a noun for the feature)

**Dramatize**:
The LLM post-process that adds emote tags and emphasis before synthesis. It keeps every spoken word (`src-tauri/src/post_process/mod.rs` `words_preserved`). Gated per (engine, model) by `supports_emote_tags`, and only for engines whose dialect the prompt can emit.
_Avoid_: post-processing (the broader pipeline), condense (the older name)

**Captions**:
Word-level timings aligned to the synthesized audio, used for playback highlighting. Either **native** (the provider returns timings) or **estimated** (CopySpeech derives them from audio duration). Engines with no timings show the text without a highlight.
_Avoid_: subtitles, transcript

**Caption frame**:
One caption state sent to the HUD and the control server: the words, the position, and the status.
_Avoid_: caption update, subtitle line

**Caption clock**:
The playback-side timer that picks the current caption frame. A caption counts as fresh for 4 seconds.
_Avoid_: caption timer

**Caption sidecar**:
The `<audio>.captions.json` file next to a saved audio file. It holds the caption alignment as plain text.
_Avoid_: caption file, subtitle file

**Caption snapshot**:
The last caption frame kept by the backend for `GET /status`.
_Avoid_: caption cache

**HUD**:
The small always-on-top window that shows the status, the waveform, and the captions while CopySpeech speaks.
_Avoid_: overlay, floating window

**Park**:
The HUD state when idle. Windows moves the window to (-10000, -10000). Linux hides it. macOS has no park step.
_Avoid_: hide, close

**Audible run**:
The period in which audio plays for one reading. The app latches it when the first audio plays.
_Avoid_: playing state

**Profile**:
A saved voice setup: engine, voice, speed, pitch, effects, text processing, and engine options. One profile is active at a time.
_Avoid_: voice preset, voice profile

**Double-copy**:
Copying the same clipboard text twice within the double-copy window. The second copy starts a reading.
_Avoid_: double press

**Double-copy window**:
The time limit between two copies. Default 1500 ms, minimum 100 ms.
_Avoid_: copy delay

**Listening**:
Double-copy detection is on. The clipboard watcher reads the listening flag.
_Avoid_: monitoring

**Global hotkey**:
The keyboard shortcut that speaks the clipboard text. Not registered on Wayland; the compositor binds it to `POST /speak` instead.
_Avoid_: shortcut key

**Speak clipboard**:
Start a reading from the current clipboard text.
_Avoid_: read clipboard

**Trigger source**:
The origin of a reading: double-copy, global hotkey, browser companion, or the **Read aloud action** on Android.
_Avoid_: trigger type

**Trigger tag**:
An identifier that marks a trigger reading for the browser companion.
_Avoid_: trigger id

**Speak request**:
One request to speak, from the control server, the hotkey, or a trigger, with an optional request id.
_Avoid_: speak call

**Reading**:
One spoken piece of text, from start to end, with its own session id.
_Avoid_: utterance, job

**Engine kind**:
The implementation family of an engine: CLI wrapper, daemon, HTTP, edge, or cloud client.
_Avoid_: engine type

**Engine wrapper**:
The Python script that adapts one engine to the CLI contract CopySpeech calls.
_Avoid_: engine script

**Engine daemon**:
A long-running local engine process. It keeps the model loaded between utterances.
_Avoid_: engine server

**Control server**:
The local HTTP server on `127.0.0.1:43117`. External scripts use it to speak, stop, and read captions.
_Avoid_: API server

**Browser companion**:
The browser extension and native host that send page text to the app and show progress on the page.
_Avoid_: browser plugin

**Native host**:
The small process Chrome starts for the companion. It relays frames between the extension and the desktop app.
_Avoid_: native messaging host

**Browser bridge**:
The desktop side of the companion: a named pipe on Windows, a Unix socket on Linux and macOS.
_Avoid_: pipe server

**Ducking**:
Lowering other audio while CopySpeech speaks.
_Avoid_: volume dip

**Post-process**:
The LLM step that rewrites text before speech.
_Avoid_: LLM step (as a general term)

**Preserve class**, **Rewrite class**:
Two classes of post-process presets. A preserve preset keeps the wording. A rewrite preset changes it.
_Avoid_: mode

**Concise**:
A post-process preset that shortens text.
_Avoid_: condense (the older name)

**Sanitize**:
Remove markup and noise from text before speech.
_Avoid_: clean

**TTS normalize**:
Rewrite numbers, symbols, and abbreviations so an engine reads them correctly. Removes URLs.
_Avoid_: text normalization

**Fragment**:
A piece of text that the paginator splits from a long reading. Each fragment is synthesized in order.
_Avoid_: chunk, segment

**Text map**:
The mapping from spoken text positions to source text positions. Used for highlights and seeking.
_Avoid_: offset table

**Speech cache**:
Saved synthesized audio, keyed by engine, voice, and post-processed text. Its budget is 256 MiB.
_Avoid_: audio cache (as a general term)

**History entry**:
One saved reading in the history list, with its text and metadata.
_Avoid_: log entry

**Storage mode**:
Whether history keeps text only, or text and audio.
_Avoid_: history mode

**Auto-delete**:
Removal of old history entries and their audio after a retention period.
_Avoid_: expiry

**Saved audio**:
The audio file that a history entry keeps, when the storage mode saves audio.
_Avoid_: recording

**Orphaned file**:
An audio or sidecar file with no history entry that points to it.
_Avoid_: stale file

**History gate**:
The check that decides whether a reading is saved to history.
_Avoid_: history filter

**Batch**:
A group of history entries replayed in order, with the fragment files they hold.
_Avoid_: queue (in the history context)

**Experimental switch**:
The master switch for experimental features. Off hides HUD, history, effects, and the hotkey in the UI.
_Avoid_: beta flag

**Draft release**:
A GitHub release that CI creates unpublished. A maintainer publishes it by hand.
_Avoid_: pre-release

**Updater manifest**:
The `latest.json` file on the latest release. The app reads it to check for updates.
_Avoid_: update feed

**Extension ID**:
The Chrome ID that the native host manifest allows to connect. Pinned by the extension's `key` field.
_Avoid_: add-on ID

### Android

**Android app**:
The on-device Android build of CopySpeech: a **Read aloud action** in the selection toolbar, a **share target** for plain text, plus a **Launcher screen**, with Kale as its only **local engine**. It has no **double-copy**, hotkeys, **HUD**, effects, **cloud engines**, or **Profile** entries.
_Avoid_: Android port, mobile companion

**Read aloud action**:
The entry in Android's **selection toolbar** that opens the Android app and starts a **reading** of the selected text. The selection-toolbar entry is named **CopySpeech**.
_Avoid_: selection action, select menu item

**Share target**:
CopySpeech's entry in the Android share sheet for plain text: sharing text from another app opens the Android app and starts a **reading** of it, like the **Read aloud action**.
_Avoid_: share intent, send target

**Selection toolbar**:
Android's text selection menu in other apps, where the **Read aloud action** (named **CopySpeech**) is offered.
_Avoid_: select menu, selection menu

**Launcher screen**:
The Android app's own screen: a paste or type box (with Clear while it holds text, and Paste to read the clipboard into it), a Recent list of the last readings on the device, the voice picker, the speed control, Play, and a Settings button in the header. The launcher icon opens it.
_Avoid_: home screen, main page

**Settings screen**:
The Android screen opened from the **Launcher screen**'s Settings button. It holds Appearance (Theme System, Light or Dark; reading text size in four steps), Reading (live captions on or off; caption style Fill, Underline or Color; a Notification settings button) and About. Each change is saved at once on the device. Hardware Back returns to the **Launcher screen**.
_Avoid_: preferences, options

**Reading screen**:
The Android screen for the active **reading**: the text with the word being spoken highlighted, Pause or Resume, and Stop.
_Avoid_: player screen, now-playing

## Open questions

- The **Qwen** entry cites ADR-0003, but `docs/adr/` holds only `0001-android-companion.md`. Record the decision with `adr`, or drop the reference. (owner: TBD)
