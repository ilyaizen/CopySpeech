# CopySpeech 1.0 — Double-copy any text, hear it read aloud (open source, cross-platform)

Hey r/rust / r/VoiceAI / r/selfhosted / r/productivity —

I've been working on this quietly for a while. Today I'm launching **CopySpeech 1.0**.

## What it is

A tiny tray app that reads your clipboard aloud when you copy the same text twice (within 1.5s). No hotkeys to memorize. It also has a Play page, a browser extension, and integrations for Hermes, Claude Code, and a few other tools.

## Why I built it

I wanted TTS that *just works* — no opening a browser tab, no pasting into a web UI, no API key management for local engines. Double-copy is the fastest trigger I've found.

## Engines

**Local (run on your machine, no API keys):**
- tiny-voca (default, ~20MB, CPU-only, every OS)
- Kale (Windows, 10 voices, ~29MB)
- Kokoro, Piper, Kitten, Qwen3-TTS, Pocket, Tontaube Flash

**Cloud (bring your own key):**
- OpenAI, ElevenLabs, Cartesia, Fish Audio, xAI, Mistral, Google Gemini, Microsoft Azure, Edge-TTS (no key)

All 17 are built in. Local ones install with one click from onboarding.

## New in 1.0

- **PDF reader view** in the browser companion (Chrome/Edge 128+): Alt+Shift+T opens a clean reader view of any PDF, reads it aloud with word highlighting, follow-scroll, click-to-seek
- Streaming playback — local engines start speaking after the first audio window (~200ms on Kale)
- Live captions — words highlight as they play
- 9 languages, RTL, dark/light, auto-updates via Tauri's signed updater

## Tech

- Backend: Rust + Tauri 2
- Frontend: Svelte 5 + TypeScript
- Build: Bun
- Targets: Windows (MSI/EXE), macOS (DMG, Intel), Linux (AppImage/.deb/.rpm)
- MIT licensed

## Links

- **GitHub:** https://github.com/ilyaizen/CopySpeech
- **Releases:** https://github.com/ilyaizen/CopySpeech/releases
- **Landing page:** https://ilyaizen.github.io/CopySpeech/

## Feedback I'm looking for

- How do the local engines perform on your hardware? (VRAM/RAM/CPU specs help)
- Browser companion UX — what's missing?
- Linux Wayland: global hotkeys don't work; double-copy/tray are the workaround. Better ideas?
- Engines or integrations you'd actually use

Happy to answer questions about the architecture, engine daemon protocol, or why I chose Svelte 5 over React 😄

---

*Independent dev in Jerusalem. Previously built Streak Calendar and visual-hn.*