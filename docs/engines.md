---
title: engines
owner: TBD
sources:
  - src-tauri/src/tts/**
  - src-tauri/src/config/tts.rs
verified: deb7653
status: current
---

# CopySpeech Engines

CopySpeech is a TTS **orchestrator**: it drives engines you choose, it does not
bundle one. Pick an engine, set it up once on the **Engine** page (API key or
local install), then create **Profiles** that bundle engine + voice + speed +
pitch + effect as one swappable unit.

> **Boundary:** the Engine page holds **credentials and setup only** (API keys,
> endpoint, install, setup test). **Voices, models, and per-engine knobs live
> in Profiles.** See [`profile-engine-settings.md`](./profile-engine-settings.md).

## Engine matrix

| Engine             | Type   | API key        | Offline | Live captions   | Installer                                              | Setup test               |
| ------------------ | ------ | -------------- | ------- | --------------- | ------------------------------------------------------ | ------------------------ |
| Edge-TTS           | cloud  | no             | no      | yes             | — (uv runs the pinned client)                          | `test_tts_engine_config` |
| Cartesia (Sonic)   | cloud  | yes            | no      | yes             | —                                                      | `test_tts_engine_config` |
| ElevenLabs         | cloud  | yes            | no      | yes             | —                                                      | `test_tts_engine_config` |
| Fish Audio         | cloud  | yes            | no      | yes (estimated) | —                                                      | `test_tts_engine_config` |
| xAI                | cloud  | yes            | no      | yes             | —                                                      | `test_tts_engine_config` |
| Mistral            | cloud  | yes            | no      | no              | —                                                      | `test_tts_engine_config` |
| OpenAI             | cloud  | yes            | no      | no              | —                                                      | `test_tts_engine_config` |
| Google Gemini TTS  | cloud  | yes            | no      | no              | —                                                      | `test_tts_engine_config` |
| Microsoft / Azure  | cloud  | yes + endpoint | no      | no              | —                                                      | `test_tts_engine_config` |
| Kitten TTS         | local  | no             | yes     | yes             | `install-extra-engines.ps1` / `.sh` (`kitten`)         | installer smoke test     |
| Piper (piper1-gpl) | local  | no             | yes     | yes             | `install-extra-engines.ps1` / `.sh` (`piper`)          | installer smoke test     |
| Kokoro TTS         | local  | no             | yes     | yes             | `install-extra-engines.ps1` / `.sh` (`kokoro`)         | installer smoke test     |
| Pocket TTS         | local  | no             | yes     | no              | `install-extra-engines.ps1` / `.sh` (`pocket`)         | installer smoke test     |
| tiny-voca          | local  | no             | yes     | yes (estimated) | `install-engine.ps1` / `.sh` (`tiny-voca`)             | installer smoke test     |
| Kale TTS           | local  | no             | yes     | yes (estimated) | `install-engine.ps1` / `.sh` (`kale`)                  | installer smoke test     |
| NeuTTS Mini        | local  | no             | yes     | yes (native)    | `install-extra-engines.ps1` / `.sh` (`neutts`)         | installer smoke test     |
| Tontaube Flash     | local  | no             | yes     | no              | `install-extra-engines.ps1` / `.sh` (`tontaube-flash`) | installer smoke test     |
| Qwen3-TTS          | local  | no             | yes     | yes             | `install-extra-engines.ps1` / `.sh` (`qwen`)           | installer smoke test     |
| HTTP server        | either | varies         | varies  | no              | — (configure in profile)                               | —                        |

## Cloud engines

Each cloud tab on the Engine page takes an API key (Microsoft also takes an
endpoint). Click **Test Setup** to synthesize a short clip with the engine's
default voice and confirm the credential works.

Edge-TTS needs no key. It uses Microsoft's free Read Aloud voices through the
pinned `edge-tts` 7.3.1 client, which CopySpeech runs with
`uv run --with edge-tts==7.3.1`. It needs `uv` on `PATH`, but no install step.

| Engine            | Where to get credentials                      |
| ----------------- | --------------------------------------------- |
| OpenAI            | <https://platform.openai.com/api-keys>        |
| ElevenLabs        | <https://elevenlabs.io/app/settings/api-keys> |
| Fish Audio        | <https://fish.audio/app/api-keys>             |
| Cartesia          | <https://cartesia.ai/console>                 |
| xAI               | <https://console.x.ai>                        |
| Mistral           | <https://console.mistral.ai/api-keys>         |
| Google Gemini TTS | <https://aistudio.google.com/app/apikey>      |
| Microsoft / Azure | Azure AI Foundry deployment key + endpoint    |

Voices, models, formats, and provider knobs (stability, similarity, etc.) are
chosen per profile — they are not set on the Engine page.

## Local engines (uv-based installers)

All local engines are managed by [`uv`](https://docs.astral.sh/uv/). The
**Install** button on each local engine tab opens the install dialog and runs the matching installer (`install-engine.ps1` / `.sh` for primary engines Kale TTS, tiny-voca, and uv; `install-extra-engines.ps1` / `.sh` for extra local engines). On Windows, the installer opens its own console window. The console shows all installer output and waits for a key press when the install ends. The dialog shows status only, and a console run stops after 2 hours. On Linux and macOS, the dialog streams the output and stops a run that prints nothing for 20 minutes or runs past 2 hours. Each local engine row shows its approximate download size.

Engines install into `%LOCALAPPDATA%\CopySpeech\engines\<engine>`. Each installer:

1. Auto-installs `uv` if missing (Astral installer first, `winget` fallback on Windows).
2. Creates a uv project (`uv init --bare`) with a stable Python pin when needed (3.12 for Kale TTS, tiny-voca, Tontaube Flash, and NeuTTS Mini).
3. Optionally runs a smoke test (`-SmokeTest`).
4. Prints a ready-to-paste profile snippet.

The installer copies `copyspeech_wrapper_common.py` beside each local wrapper.
For a manual wrapper update, copy the matching helper into the engine's
`scripts/` directory first. Then copy the wrapper with its existing filename.
The two-file update is not atomic. Older standalone wrappers need no helper.

Common flags: `-Engine <id>`, `-Force` (reinstall), `-SmokeTest` (synthesize one clip),
`-Cuda` (GPU acceleration, see below).

| Engine         | Installer                                          | Size                | Notes                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| -------------- | -------------------------------------------------- | ------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Kale TTS       | `install-engine.ps1 -Engine kale`                  | ~29MB               | Primary. English text only; 10 voices (US + British); 7.5M params, CPU-only int8 ONNX. Captions are estimated. Voices are synthetic designs (Maya-1 policy): never present output as a human recording.                                                                                                                                                                                                                                                     |
| tiny-voca      | `install-engine.ps1 -Engine tiny-voca`             | ~27MB               | Primary. English text only; 2 voices (F2, M2); CPU-only ONNX. Captions are estimated.                                                                                                                                                                                                                                                                                                                                                                       |
| Kitten TTS     | `install-extra-engines.ps1 -Engine kitten`         | ~28–82MB            | 8 voices, CPU ONNX. Model downloads on first use.                                                                                                                                                                                                                                                                                                                                                                                                           |
| Piper          | `install-extra-engines.ps1 -Engine piper`          | ~63MB/voice         | Drop `.onnx` + `.onnx.json` into `engines/piper/voices/`.                                                                                                                                                                                                                                                                                                                                                                                                   |
| Kokoro TTS     | `install-extra-engines.ps1 -Engine kokoro`         | ~353MB              | Natural voices, broad accent coverage. Shared model.                                                                                                                                                                                                                                                                                                                                                                                                        |
| Pocket TTS     | `install-extra-engines.ps1 -Engine pocket`         | ~226MB              | Kyutai Pocket; 14 voices in 6 languages. CPU-first.                                                                                                                                                                                                                                                                                                                                                                                                         |
| Tontaube Flash | `install-extra-engines.ps1 -Engine tontaube-flash` | ~670 MB CPU weights | English only, one voice (Marcus). No word captions. Optional NVIDIA CUDA requires a separate runtime and GPU weights. The Windows CUDA path has been tested; Linux and macOS installs have not. The Windows CUDA runtime (PyTorch cu126) does not support RTX 50 (Blackwell) GPUs.                                                                                                                                                                          |
| NeuTTS Mini    | `install-extra-engines.ps1 -Engine neutts`         | ~79 MB              | English only, two built-in voices (Arthur, Nora), 37M params, CPU only (no PyTorch or GPU), no voice cloning. Native word captions. The Hugging Face repo `neuphonic/neutts-mini-1` is gated: the installer needs an account that has accepted its terms, logged in with `hf auth login` or `HF_TOKEN`. Weights are under the NeuTTS Open License 1.1 (free research and limited commercial use; large-revenue commercial deployments need a paid licence). |
| Qwen3-TTS      | `install-extra-engines.ps1 -Engine qwen`           | ~2.5–4.5GB          | Multilingual; 9 built-in voices; the selected model downloads on first use.                                                                                                                                                                                                                                                                                                                                                                                 |

Edge-TTS has no installer script: CopySpeech runs its pinned client through
`uv` on demand (see [Cloud engines](#cloud-engines)).

Manual run (if you prefer the terminal):

```powershell
./scripts/install-engine.ps1 -Engine kale   # or tiny-voca / uv
./scripts/test-engine.ps1 -Engine kale      # verify any installed engine
```

### Resident models

Each local engine can keep its model in RAM between utterances. CopySpeech starts
the wrapper in `--serve` mode and talks to it over a pipe. Most wrappers also
synthesize a throwaway phrase before reporting ready; Qwen does not. This moves
the one-off costs of a first call (phonemizer init, ONNX graph warmup)
during background startup instead of on your first utterance. Piper additionally
streams sentence by sentence, so audio starts before the passage is finished.

Switching voice, engine, or the GPU toggle restarts that engine's process: the
utterance that triggered the switch runs one-shot, and the next one is warm.
Nothing is left running after CopySpeech quits.

If an engine was installed before this existed, its wrapper is out of date and
CopySpeech silently stays on the slower one-shot path. Re-run its installer with
`-Force` to pick up the new wrapper.

### GPU acceleration

Off by default. Two steps, both required:

1. Re-run the installer with `-Cuda`. It adds the GPU runtime to that engine's
   own project (`onnxruntime-gpu` plus the NVIDIA CUDA/cuDNN wheels; a CUDA
   build of torch for Pocket) and then proves it by synthesizing a clip on the
   GPU. Nothing is installed system-wide.
2. Turn on **GPU acceleration** in that engine's profile settings.

Needs an NVIDIA GPU and a current driver. If the GPU is unavailable at
synthesis time the engine says so in the log rather than quietly using the CPU.

Pocket is the exception worth knowing about: it is designed for CPU, and on a
fast laptop chip the GPU is no quicker. It pays off on thread-limited machines.

## HTTP servers

Any TTS engine that exposes an HTTP API (OpenAI-compatible or custom) is
configured **per profile**: URL template, method, headers, body template,
voice, response format, timeout. The URL and body templates accept three
placeholders: `{text}`, `{raw_text}`, and `{voice}` (`src-tauri/src/tts/http.rs`).
For the boundary between profile and global HTTP settings, see
[`profile-engine-settings.md`](./profile-engine-settings.md#engine-matrix).

## Adding a new engine

1. Implement `TtsBackend` (`src-tauri/src/tts/mod.rs`) and register the module there.
2. Add a `TtsEngine` variant (`src-tauri/src/config/tts.rs`) and a catalog entry
   (`src-tauri/src/tts/catalog.rs`).
3. Add an Engines page setup entry (`CLOUD_ENGINES` or `LOCAL_ENGINES` in
   `src/lib/components/engine/engine-meta.ts`).
4. Local engines: add the engine branch to `install-engine.ps1` / `.sh` (primary) or `install-extra-engines.ps1` / `.sh` (secondary).
