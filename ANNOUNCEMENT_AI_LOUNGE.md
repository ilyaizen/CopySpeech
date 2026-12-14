# CopySpeech 1.0 — Public Launch

Hey AI Lounge! 👋

After keeping it private for a while, I'm excited to share **CopySpeech 1.0** — a lightweight, cross-platform AI text-to-speech orchestrator that reads your clipboard aloud on double-copy.

## What it does

Copy any text twice within 1.5 seconds → CopySpeech speaks it. No hotkeys to learn, no window to open. It just works.

## Highlights

- **17 built-in engines** — 8 local (Kale, tiny-voca, Kokoro, Piper, Kitten, Qwen3-TTS, Pocket, Tontaube Flash) + 9 cloud (OpenAI, ElevenLabs, Cartesia, Fish Audio, xAI, Mistral, Google Gemini, Microsoft Azure, Edge-TTS)
- **One-click local installs** — tiny-voca on every OS, Kale on Windows; no Python/uv hassle
- **Live captions** — words highlight as they play (engines that report timings)
- **Streaming playback** — local engines start speaking after the first audio window
- **Browser companion** — reads selected text on any page with word-level highlighting; new in 1.0: **PDF reader view** (Chrome/Edge 128+, Alt+Shift+T)
- **Integrations** — Hermes Desktop, DeepSeek Harness, Pi extension, Claude Code plugin
- **9 languages**, RTL layouts, dark/light themes, tray icon, auto-updates

## Why 1.0 now?

The core loop is solid: double-copy → instant audio → live captions. Local engines run on CPU-only machines and low-VRAM GPUs. The browser companion works across Chrome/Edge/Brave/Vivaldi/Arc/Opera on all three desktop platforms. Auto-updates are wired via Tauri's signed updater.

## Links

- **GitHub:** https://github.com/ilyaizen/CopySpeech (MIT licensed)
- **Releases:** https://github.com/ilyaizen/CopySpeech/releases
- **Landing page:** https://ilyaizen.github.io/CopySpeech/
- **Docs:** https://github.com/ilyaizen/CopySpeech/tree/main/docs

## Feedback wanted

- Engine preferences on your hardware (VRAM/RAM/CPU)
- Browser companion UX on your workflow
- Missing engines or integrations you'd use
- Linux Wayland hotkey workarounds

Built with Rust + Tauri 2 (backend), Svelte 5 + TypeScript (frontend), Bun. Runs on Windows, macOS (Intel + Apple Silicon via Rosetta), Linux (AppImage/.deb/.rpm).

---

*Made with Rust + robots by @ilyaizen (Jerusalem, Israel)*