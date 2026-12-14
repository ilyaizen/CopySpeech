# CopySpeech 1.0 — Clipboard AI TTS goes public

**Double-copy any text. CopySpeech reads it aloud.**

After building privately, I'm launching CopySpeech 1.0 — a lightweight cross-platform AI text-to-speech orchestrator.

## The hook

Copy text twice within 1.5s → hear it spoken. No hotkeys, no UI to open. Tray icon + Play page + browser companion are there when you need them.

## Stack

- **Backend:** Rust + Tauri 2
- **Frontend:** Svelte 5 + TypeScript
- **Runtime:** Bun
- **Platforms:** Windows, macOS (Intel), Linux (AppImage/.deb/.rpm)
- **License:** MIT

## Engines (17 built-in)

| Local (offline) | Cloud |
|---|---|
| Kale, tiny-voca, Kokoro, Piper | OpenAI, ElevenLabs, Cartesia |
| Kitten, Qwen3-TTS, Pocket | Fish Audio, xAI, Mistral |
| Tontaube Flash | Google Gemini, Microsoft Azure, Edge-TTS |

Local engines install with one click from onboarding. tiny-voca runs everywhere; Kale on Windows.

## New in 1.0

- **PDF reader view** in browser companion (Chrome/Edge 128+, Alt+Shift+T) — reads PDF text aloud with word highlighting, follow-scroll, click-to-seek
- **Streaming playback** — local engines start speaking after first audio window
- **Live captions** — word-level highlighting synced to audio clock
- **Integrations:** Hermes Desktop, DeepSeek Harness, Pi extension, Claude Code plugin

## Links

- **Repo:** https://github.com/ilyaizen/CopySpeech
- **Releases:** https://github.com/ilyaizen/CopySpeech/releases
- **Landing:** https://ilyaizen.github.io/CopySpeech/
- **Docs:** /docs folder in repo

---

Built by @ilyaizen — independent developer, Jerusalem. Previously built Streak Calendar (121★) and visual-hn.