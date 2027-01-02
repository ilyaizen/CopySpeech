---
title: Text preparation – overview
owner: TBD
sources:
  - src-tauri/src/sanitize/**
  - src-tauri/src/post_process/**
  - src-tauri/src/config/post_process.rs
  - src-tauri/src/config/sanitization.rs
  - src-tauri/src/commands/post_process.rs
  - src-tauri/src/emote.rs
  - src-tauri/src/pagination.rs
  - src-tauri/src/text_map.rs
  - src-tauri/src/commands/tts/synthesis.rs
  - src-tauri/src/commands/tts/helpers.rs
  - src-tauri/src/clipboard/mod.rs
  - src-tauri/src/browser_bridge.rs
  - src-tauri/src/tts/catalog.rs
  - src-tauri/src/tts/captions.rs
  - src/lib/components/settings/post-process-settings.svelte
  - src/lib/components/settings/post-process-templates.ts
  - src/lib/components/settings/sanitization-settings.svelte
  - src/lib/components/settings/advanced-settings.svelte
  - src/lib/components/settings/pagination-settings.svelte
verified: deb7653
status: current
---

# Text preparation

Text preparation turns copied text into the text an engine speaks. It cleans the text, can ask an LLM to add emote tags or shorten it, splits the result into fragments, and keeps a map from spoken words back to the copied words.

## What it does

- **Sanitize**: removes markdown syntax, removes URLs and citations, folds Unicode look-alikes, expands symbols and units, and drops control and invisible characters (`src-tauri/src/sanitize/mod.rs:sanitize_text`).
- **LLM post-process**: sends sanitized text to an OpenAI-compatible chat endpoint. The active template sets what the model can change (`src-tauri/src/post_process/mod.rs:try_process_for_profile`).
  - **Dramatize** (`preserve` class) adds emote tags and emphasis. Every spoken word must survive (`src-tauri/src/config/post_process.rs:builtin_templates`, `src-tauri/src/post_process/mod.rs:words_preserved`).
  - **Concise** (`rewrite` class) shortens text for listening. It can change words and runs on any engine (`src-tauri/src/config/post_process.rs:CONCISE_PROMPT`).
- **Paginate**: splits text into fragments at sentence boundaries. The first fragment is short, so audio starts sooner (`src-tauri/src/pagination.rs:paginate_text`).
- **Text map**: aligns spoken words with copied words. The browser companion uses it for highlights and click-to-seek (`src-tauri/src/text_map.rs:align`).

## Who uses it

| Who                                                           | How it uses this feature                                 | Code                                                                                                       |
| ------------------------------------------------------------- | -------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| Readers: double-copy, hotkey, tray, Play page, control server | Start a reading. Sanitize runs first.                    | `src-tauri/src/commands/tts/synthesis.rs:speak_now_internal`, `src-tauri/src/clipboard/mod.rs`             |
| Browser companion                                             | Gets the text map and fragment spans for highlights.     | `src-tauri/src/browser_bridge.rs:start_browser_reading`, `src-tauri/src/browser_bridge.rs:begin_trigger`   |
| Captions                                                      | Strip emote tags and tokenize words with the same rules. | `src-tauri/src/tts/captions.rs:estimate_alignment`, `src-tauri/src/tts/captions.rs:stripped_of_emote_tags` |
| History and speech cache                                      | Look up saved audio by fragment text.                    | `src-tauri/src/commands/tts/synthesis.rs:find_cached_reading`                                              |
| Settings                                                      | Edit sanitization, pagination, providers, and templates. | `src/lib/components/settings/`                                                                             |

> Inferred: The Concise template targets long reads. Its prompt says "fast to listen to" (`src-tauri/src/config/post_process.rs:CONCISE_PROMPT`).

## Pipeline (C4 level 3)

```mermaid
flowchart TB
    copied["Copied or selected text"]
    subgraph san["Sanitize (sanitize/mod.rs)"]
        md["Markdown strip"]
        norm["TTS normalize"]
        clean["Cleanup"]
    end
    gate{"Post-process gate"}
    call["process: chat request"]
    llm["LLM provider (external)"]
    cls{"Preserve class?"}
    wp{"Every word kept?"}
    tagsan["Tag-safe sanitize"]
    plain["Standard sanitize"]
    pag["paginate_text"]
    frags["Fragments with source spans"]
    engine["Engine synthesis"]
    tmap["align: text map"]
    capt["Captions and browser highlight"]

    copied --> md --> norm --> clean --> gate
    gate -->|"skipped: text kept"| pag
    gate -->|"runs"| call
    call -->|"HTTPS"| llm
    llm -->|"reply"| cls
    call -.->|"error: text kept"| pag
    cls -->|"yes"| wp
    cls -->|"no: Rewrite"| plain
    wp -->|"yes"| tagsan
    wp -->|"no: text kept"| pag
    tagsan --> pag
    plain --> pag
    pag --> frags --> engine
    copied -.->|"raw text"| tmap
    clean -.->|"spoken text"| tmap
    tmap --> capt
```

Each entry point sanitizes once before the gate. `speak_queued` does not sanitize. Its callers do (`src-tauri/src/commands/tts/synthesis.rs:speak_queued_internal`). Step order and branches live in [flows](flows.md).

## Components

| Component           | Responsibility                                                       | Code                                                                                                                                                 |
| ------------------- | -------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| Sanitizer           | Runs three passes in order: markdown, TTS normalize, cleanup         | `src-tauri/src/sanitize/mod.rs:sanitize_text`                                                                                                        |
| Markdown stripper   | Removes the markdown kinds the config enables                        | `src-tauri/src/sanitize/markdown.rs:strip_markdown`                                                                                                  |
| TTS normalizer      | Folds Unicode, removes URLs and citations, expands symbols and units | `src-tauri/src/sanitize/tts_normalize.rs:sanitize_tts`                                                                                               |
| Cleanup             | Fixes spacing and punctuation left by earlier passes                 | `src-tauri/src/sanitize/cleanup.rs:cleanup_artifacts`                                                                                                |
| Tag-safe sanitizer  | Sanitizes LLM output and keeps `[...]` tags intact                   | `src-tauri/src/sanitize/mod.rs:sanitize_text_tag_safe`                                                                                               |
| Post-process gate   | Decides run or skip for one reading, with a reason                   | `src-tauri/src/post_process/mod.rs:post_process_skip_reason_for_profile`                                                                             |
| Post-process runner | Calls the provider. Returns the original text on any failure         | `src-tauri/src/post_process/mod.rs:try_process_for_profile`, `src-tauri/src/post_process/mod.rs:process`                                             |
| Word check          | Confirms that a Dramatize reply keeps every spoken word              | `src-tauri/src/post_process/mod.rs:words_preserved`                                                                                                  |
| Engine gate inputs  | Builds the gate from the engine, model, and Experimental switch      | `src-tauri/src/commands/tts/helpers.rs:post_process_gate_for_effective`                                                                              |
| Emote tag scanner   | Finds `[...]` and `<...>` spans with byte and UTF-16 offsets         | `src-tauri/src/emote.rs:find_tag_spans`, `src-tauri/src/emote.rs:find_angle_tag_spans`                                                               |
| Paginator           | Splits text into fragments with UTF-16 source spans                  | `src-tauri/src/pagination.rs:paginate_text`                                                                                                          |
| Text map            | Aligns spoken words to copied words and maps offsets back            | `src-tauri/src/text_map.rs:align`, `src-tauri/src/text_map.rs:TextAlignment`                                                                         |
| Config              | Stores settings, folds legacy fields, repairs dangling ids           | `src-tauri/src/config/sanitization.rs`, `src-tauri/src/config/post_process.rs:PostProcessConfig::normalize`                                          |
| Commands            | Returns builtin templates and checks the provider key                | `src-tauri/src/commands/post_process.rs:get_builtin_post_process_templates`, `src-tauri/src/commands/post_process.rs:check_post_process_credentials` |

## Dependencies

- **LLM provider (external)**: an OpenAI-compatible endpoint, reached over HTTP or HTTPS from the Rust core (see [containers](../../architecture/c4-containers.md)).
  - Reply request: `POST {base_url}/chat/completions` (`src-tauri/src/post_process/mod.rs:process`).
  - Model list and key check: `GET {base_url}/models` (`src-tauri/src/commands/config.rs:list_post_process_models`, `src-tauri/src/commands/post_process.rs:check_post_process_credentials`).
  - Presets: Groq (default), OpenAI, Z.AI, OpenRouter, Ollama (local), and Cerebras (`src-tauri/src/config/post_process.rs:default_providers`). Any other OpenAI-compatible base URL works once added.
- **Keys**: `POST_PROCESS_API_KEY` and the provider key in `config.json`. See [configuration](../../operations/config.md#environment-variables). Resolution uses `src-tauri/src/secrets.rs:resolve`.
- **Engines**: the emote-tag gate asks the engine catalog (`src-tauri/src/tts/catalog.rs:supports_emote_tags`, `src-tauri/src/tts/catalog.rs:dramatize_prompt_override`). The engine list lives in the [engines](../engines/README.md) feature.

## Gates

- The post-process step runs only when the global `post_process.enabled` is on and Experimental is on (`src-tauri/src/post_process/mod.rs:post_process_skip_reason_for_profile`).
- Automatic runs also need the active profile's `post_process.enabled` and `require_request_flag` off (`src-tauri/src/post_process/mod.rs:post_process_requested_for_profile`).
- Explicit requests (control server `post_process`, CLI `--post-process`) skip the profile switch and `min_chars`. Global enable and Experimental still apply.
- Dramatize also needs an engine and model that read tags (`src-tauri/src/tts/catalog.rs:supports_emote_tags`). Concise does not.
- Sanitize runs only when `sanitization.enabled` is on. URL, citation, Unicode, and symbol handling sit under `tts_normalization.enabled` (`src-tauri/src/sanitize/mod.rs:sanitize_text`).

Field-level detail: [data](data.md).

## Open questions

- URLs: remove them, or speak them as domains? The code removes them (`src-tauri/src/sanitize/tts_normalize.rs:remove_urls`). (owner: TBD)
- Math operators: keep them silent? `remove_unpronounceable` drops U+2190–U+2BFF, which includes operators such as ≤ and √ (`src-tauri/src/sanitize/tts_normalize.rs:remove_unpronounceable`). (owner: TBD)
- File output: paginate long text? With `output.enabled`, speak_now sends the whole text in one synthesis call (`src-tauri/src/commands/tts/synthesis.rs:speak_now_internal`). (owner: TBD)
- Provider input limit: which one applies? `src-tauri/src/pagination.rs:TOKEN_HARD_CAP` says the synthesis path already enforces 4096. Nothing in `src-tauri/src` enforces it apart from that constant. (owner: TBD)
- Browser readings: paginate after the LLM step? Automatic Dramatize changes the text after the companion builds its tiles. (owner: TBD)
- Concise output: add a word or length check? It has neither (`src-tauri/src/post_process/mod.rs:try_process_for_profile`). (owner: TBD)
- Empty template prompt: reject it or send it as is? The backend accepts it and sends the bare text (`src-tauri/src/post_process/mod.rs:build_prompt`). (owner: TBD)
- `fragment_size` bounds: set a lower and upper limit? The config sets none (`src-tauri/src/config/sanitization.rs:PaginationConfig`). (owner: TBD)
- Is a 5-second request timeout right for slow providers? The default is `timeout_secs: 5` and no settings control sets it (`src-tauri/src/config/post_process.rs:default_timeout_secs`). (owner: TBD)

## See also

- [Glossary](../../glossary.md): Dramatize, Emote tags, Captions.
- [Data](data.md): stored fields, fixed limits, and writers.
- [Flows](flows.md): plain text to fragments, the Dramatize path with failures, and the text map.
- [Trigger](../trigger/README.md): starts readings and truncates copied text after sanitize.
- [Engines](../engines/README.md): engine list and per-model emote support.
- [Playback](../playback/README.md): plays the fragments.
- [Captions and HUD](../captions-hud/README.md): consumes emote-tag stripping and tokens.
- [History and cache](../history-cache/README.md): replays saved audio by fragment text.
- [Settings and profiles](../settings-profiles/README.md): owns profiles that hold per-profile Dramatize settings.
- [Browser companion](../browser-companion/README.md): uses the text map for highlights.
- [External control](../external-control/README.md): the control server's `post_process` request field.
