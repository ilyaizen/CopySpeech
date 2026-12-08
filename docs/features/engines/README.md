---
title: Engines – overview
owner: TBD
sources:
  - src-tauri/src/tts/**
  - src-tauri/src/config/tts.rs
  - src-tauri/src/commands/tts/**
  - src-tauri/src/commands/install.rs
  - scripts/engines/**
  - scripts/lib/copyspeech_wrapper_common.py
  - src/routes/engines/**
  - src/routes/voices/**
  - src/lib/components/engine/**
verified: deb7653
status: current
---

# Engines

The engine layer turns text into audio. Each TTS provider sits behind one Rust trait, `TtsBackend`. The rest of the app asks for audio bytes or a PCM stream. It does not need to know which provider made them.

## What it does

- Speaks text with the active profile's engine – `src-tauri/src/commands/tts/synthesis.rs` `speak_now_internal`.
- Lists engines and their built-in voices – `list_tts_engines`, `list_tts_voices` in `src-tauri/src/commands/tts/voices.rs`.
- Fetches provider voice lists for five API-key engines and caches them – `src-tauri/src/commands/tts/voices.rs` `fetch_provider_voices`.
- Previews a voice – `preview_voice` in `src-tauri/src/commands/tts/voices.rs`.
- Tests engine setup – local engines synthesize one short clip (`test_local_engine`). Cloud engines check that a key exists. Edge-TTS sends one short request (`test_tts_engine_config`). Code: `src-tauri/src/commands/tts/health.rs`.
- Keeps local models loaded between utterances – `src-tauri/src/tts/local_daemon.rs`.

Engine kinds and the support matrix live in [Engine kinds](../../architecture/c4-containers.md#engine-kinds) and [the public engine matrix](../../engines.md). This page does not repeat them. Terms follow the [glossary](../../glossary.md).

## Components (C4 level 3)

```mermaid
flowchart TB
    ui["Engines and Voices pages<br/>src/routes/engines, src/routes/voices"]
    subgraph core["Rust core"]
        cmds["Engine commands<br/>commands/tts/voices.rs, health.rs, credentials.rs"]
        factory["Backend factory<br/>commands/tts/helpers.rs create_backend_from_effective"]
        synth["Synthesis and retry<br/>commands/tts/synthesis.rs"]
        trait["TtsBackend trait<br/>tts/mod.rs"]
        catalog["Engine catalog<br/>tts/catalog.rs list_engines"]
        cfg["Engine config<br/>config/tts.rs"]
        cache["Voice cache file<br/>commands/tts/voices.rs"]
        cli["CLI runner<br/>tts/cli.rs CliTtsBackend"]
        daemon["Daemon manager<br/>tts/local_daemon.rs"]
        cloud["Cloud clients<br/>tts/openai.rs, elevenlabs.rs, cartesia.rs, fish.rs, xai.rs, mistral.rs, google.rs, microsoft.rs"]
        edge["Edge-TTS backend<br/>tts/edge.rs"]
        http["HTTP backend<br/>tts/http.rs"]
    end
    wrappers["Python wrappers<br/>scripts/engines/copyspeech-*.py"]
    uv["uv runner"]
    apis(["Cloud TTS APIs"])
    custom(["Custom HTTP server"])
    ms(["Microsoft Read Aloud"])

    ui -->|"Tauri commands"| cmds
    cmds --> catalog
    cmds --> cache
    cmds --> factory
    factory --> cfg
    synth -->|"calls"| trait
    factory -->|"builds"| cli
    factory -->|"builds"| cloud
    factory -->|"builds"| edge
    factory -->|"builds"| http
    cli -.->|"implements"| trait
    cloud -.->|"implements"| trait
    edge -.->|"implements"| trait
    http -.->|"implements"| trait
    cli -->|"daemon first"| daemon
    daemon -->|"stdin and stdout pipe"| wrappers
    cli -->|"one-shot process"| wrappers
    edge -->|"uv run"| uv
    uv --> ms
    cloud -->|"HTTPS"| apis
    http -->|"HTTP"| custom
```

| Component                | Responsibility                                                                 | Code                                                                                                    |
| ------------------------ | ------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------- |
| TtsBackend               | Common contract: synthesize, stream, health check, prewarm, failure policy     | `src-tauri/src/tts/mod.rs` `TtsBackend`                                                                 |
| Engine catalog           | One entry per engine: label, options, flags, built-in voices                   | `src-tauri/src/tts/catalog.rs` `list_engines`                                                           |
| Engine config            | Global credentials and daemon idle timeout                                     | `src-tauri/src/config/tts.rs` `TtsConfig`                                                               |
| Profile engine options   | Typed knobs per engine, carried by a voice profile                             | `src-tauri/src/config/tts.rs` `ProfileEngineOptions`                                                    |
| Backend factory          | Builds one backend from the effective request                                  | `src-tauri/src/commands/tts/helpers.rs` `create_backend_from_effective`                                 |
| CLI runner               | Local engines: resident daemon first, one-shot process otherwise               | `src-tauri/src/tts/cli.rs` `CliTtsBackend`                                                              |
| Daemon manager           | Pool of resident wrapper processes: start, reuse, reap, kill                   | `src-tauri/src/tts/local_daemon.rs` `prewarm`, `try_stream`, `reap_expired`                             |
| Cloud clients            | One module per provider: request, error mapping, streams                       | `src-tauri/src/tts/openai.rs` and seven sibling files                                                   |
| Edge-TTS backend         | Runs the pinned edge-tts client through uv, with a shared cooldown             | `src-tauri/src/tts/edge.rs` `EdgeTtsBackend`                                                            |
| HTTP backend             | Sends a templated request to a user-set server                                 | `src-tauri/src/tts/http.rs` `HttpTtsBackend`                                                            |
| Retry and failure policy | Batch retries, streaming failure handling                                      | `src-tauri/src/commands/tts/synthesis.rs` `synthesize_async`, `retry_synthesis`, `drain_chunk_stream`   |
| Voice commands and cache | Provider voice lists, cache file, previews                                     | `src-tauri/src/commands/tts/voices.rs` `list_tts_voices`, `get_cached_voices`                           |
| Setup tests              | Local engines: one clip. Cloud engines: key check only. Edge-TTS: one request. | `src-tauri/src/commands/tts/health.rs` `test_local_engine`, `test_tts_engine_config`, `test_tts_engine` |
| Credential checks        | Key checks per provider                                                        | `src-tauri/src/commands/tts/credentials.rs` `has_engine_credentials`, `check_*_credentials`             |
| Python wrappers          | Engine scripts with a one-shot CLI and a `--serve` mode                        | `scripts/engines/copyspeech-*.py`, `scripts/lib/copyspeech_wrapper_common.py`                           |
| Runtime status           | Installed flag and CPU or CUDA verdict for the Engines page                    | `src-tauri/src/commands/install.rs` `engine_runtime_status`, `EngineRuntimeStatus`                      |

## Request path in brief

1. The Engines or Voices page calls a Tauri command. Speech requests come from the speak pipeline.
2. The factory reads the profile and global config. It builds one backend object for the request.
3. `synthesis.rs` picks the batch path or the streaming path. Streaming needs `supports_streaming` and `runtime_ready` on the backend.
4. The backend runs its own transport: daemon, one-shot process, cloud HTTP, Edge process, or HTTP server.

Step details and failure paths live in [flows](flows.md). Daemon states live in [states](states.md). Stored fields live in [data](data.md).

## External dependencies

| Dependency                                | Used for                                                  | Code                                                                                                        |
| ----------------------------------------- | --------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| Cloud TTS APIs                            | Synthesis and voice lists                                 | `openai.rs`, `elevenlabs.rs`, `cartesia.rs`, `fish.rs`, `xai.rs`, `mistral.rs`, `google.rs`, `microsoft.rs` |
| Microsoft Read Aloud                      | Edge-TTS voices, through the pinned edge-tts 7.3.1 client | `src-tauri/src/tts/edge.rs` `EdgeTtsBackend::request`                                                       |
| uv                                        | Runs the Edge-TTS client and each local engine project    | `src-tauri/src/tts/edge.rs`, `src-tauri/src/commands/tts/helpers.rs` `first_class_local_cli`                |
| Python runtime inside each engine project | Runs the wrappers                                         | `scripts/engines/`                                                                                          |
| Engine model files                        | Model weights for local engines                           | Installers and first use. See [engines.md](../../engines.md)                                                |
| User HTTP server                          | HTTP engine target                                        | `src-tauri/src/tts/http.rs` `HttpTtsBackend::synthesize`                                                    |
| OS process tools                          | Abort kills the CLI process tree                          | `src-tauri/src/tts/cli.rs` `kill_process_tree`                                                              |

## Depends on and used by

- Uses [Settings and profiles](../settings-profiles/README.md) for profile and engine option data.
- Uses [Install and updates](../install-and-updates/README.md), which writes engine folders and installs uv.
- Feeds PCM to [Playback](../playback/README.md) and captions to [Captions HUD](../captions-hud/README.md).
- Reads and writes speech cache data for [History and cache](../history-cache/README.md).
- Gets speak requests from [Trigger](../trigger/README.md), [External control](../external-control/README.md), and [Browser companion](../browser-companion/README.md).
- Receives text prepared by [Text preparation](../text-preparation/README.md).

> Inferred: the sibling links describe roles from the code paths. Each sibling README confirms or corrects its role.

## Open questions

- Which kind is Edge-TTS: cloud or local? The glossary lists no Edge-TTS entry, and Edge-TTS needs no key. (owner: product)
- Does cloud synthesis need a request timeout? The code sets none. See [flows](flows.md). (owner: engineering)
- Does the Engines page need a warm or cold state? It shows installed and provider only today. See [states](states.md). (owner: product)

## See also

[Data](data.md) · [States](states.md) · [Flows](flows.md) · [Engine kinds](../../architecture/c4-containers.md#engine-kinds) · [Engine matrix](../../engines.md) · [Config](../../operations/config.md) · [Glossary](../../glossary.md)
