---
title: Text preparation – flows
owner: TBD
sources:
  - src-tauri/src/sanitize/**
  - src-tauri/src/post_process/**
  - src-tauri/src/config/post_process.rs
  - src-tauri/src/config/sanitization.rs
  - src-tauri/src/emote.rs
  - src-tauri/src/pagination.rs
  - src-tauri/src/text_map.rs
  - src-tauri/src/commands/tts/synthesis.rs
  - src-tauri/src/commands/tts/helpers.rs
  - src-tauri/src/clipboard/mod.rs
  - src-tauri/src/browser_bridge.rs
verified: deb7653
status: current
---

# Text preparation – flows

Three flows matter here: plain text to fragments, the Dramatize path with its failure fallback, and the text map that links spoken words to copied words.

## Plain text to fragments

Entry: `speak_now_internal` (`src-tauri/src/commands/tts/synthesis.rs:speak_now_internal`). The double-copy path reaches the same steps through `speak_queued`. See the notes below the diagram.

```mermaid
sequenceDiagram
    autonumber
    actor U as Reader
    participant SP as speak_now_internal
    participant SAN as sanitize_text
    participant GATE as post-process gate
    participant PAG as paginate_text
    participant ENG as Engine synthesis
    U->>SP: text from hotkey, Play page, tray, or control server
    SP->>SAN: sanitize_text with sanitization config
    SAN-->>SP: spoken text after markdown, TTS normalize, cleanup
    SP->>SP: wait for queue lock, check abort
    SP->>GATE: skip reason for this reading
    GATE-->>SP: skipped (default: post-process off)
    alt pagination on and file output off, text over first budget
        SP->>PAG: paginate_text spoken text
        PAG-->>SP: fragments with text, index, total, UTF-16 span
        loop each fragment
            SP->>ENG: synthesize fragment
        end
    else short text, or file output on
        SP->>ENG: synthesize whole text
    end
```

Notes:

- The sanitize step runs before the queue wait (`src-tauri/src/commands/tts/synthesis.rs:speak_now_internal`, call near line 1384). Empty text after sanitize returns "Nothing to speak".
- The gate skips when `post_process.enabled` is off. That is the default (`src-tauri/src/config/post_process.rs:PostProcessConfig` default).
- `should_paginate` compares the text with the first budget (`src-tauri/src/pagination.rs:should_paginate`). Text at or below that budget is one fragment.
- With `output.enabled`, the branch skips pagination (`src-tauri/src/commands/tts/synthesis.rs:speak_now_internal`, condition near line 1593). See the open question in [overview](README.md#open-questions).
- The speech cache lookup paginates too (`src-tauri/src/commands/tts/synthesis.rs:find_cached_reading`), so cached fragments use the same boundaries.
- `speak_queued_internal` (double-copy and browser) runs the post-process step, then paginates the result (`src-tauri/src/commands/tts/synthesis.rs:speak_queued_internal`, paginate call near line 2386). It does not sanitize. Its callers sanitize first (`src-tauri/src/clipboard/mod.rs`, `src-tauri/src/browser_bridge.rs:start_browser_reading`).
- Double-copy truncates the sanitized text to `trigger.max_text_length` after sanitize (`src-tauri/src/clipboard/mod.rs`). Trigger details live in the [trigger](../trigger/README.md) feature.

Sanitize order inside `sanitize_text` (`src-tauri/src/sanitize/mod.rs:sanitize_text`):

1. Markdown, when `markdown.enabled` (`src-tauri/src/sanitize/markdown.rs:strip_markdown`).
2. TTS normalize, when `tts_normalization.enabled` (`src-tauri/src/sanitize/tts_normalize.rs:sanitize_tts`). Inside: Unicode folds and invisible-character removal, glyph removal, URL removal, citation removal, slash and abbreviation expansion, unit and symbol expansion, punctuation, cleanup, and leading-orphan strip.
3. Cleanup (`src-tauri/src/sanitize/cleanup.rs:cleanup_artifacts`). Runs only when sanitization is on.

## Dramatize path with LLM failure and fallback

Entry: `try_process_for_profile` (`src-tauri/src/post_process/mod.rs:try_process_for_profile`). It runs after sanitize and before pagination. The HUD shows "synthesizing" before the request when the gate says run (`src-tauri/src/commands/tts/synthesis.rs:speak_now_internal`, near line 1471).

```mermaid
sequenceDiagram
    autonumber
    participant SP as speak_now or speak_queued
    participant TP as try_process_for_profile
    participant PR as process
    participant LLM as LLM provider
    participant WP as words_preserved
    participant SAN as sanitize_text_tag_safe
    participant PAG as paginate_text
    SP->>TP: text, post-process config, gate, request flag
    alt gate says skip
        TP-->>SP: original text (info log for Experimental or engine gate)
    else gate says run
        TP->>PR: active template prompt with text
        PR->>LLM: POST base_url/chat/completions with timeout_secs
        alt reply has content
            LLM-->>PR: choices with message content
            PR-->>TP: trimmed reply
            alt Preserve class (Dramatize)
                TP->>WP: original and reply, tags and angle wraps ignored
                alt every spoken word kept
                    WP-->>TP: true
                    TP->>SAN: tag-safe sanitize of reply
                    SAN-->>TP: text to speak
                else word changed or lost
                    WP-->>TP: false
                    TP-->>SP: original text (warning log)
                end
            else Rewrite class (Concise)
                TP->>TP: standard sanitize, no word check
                TP-->>SP: text to speak
            end
        else error with no key, bad status, timeout, parse, or empty reply
            PR-->>TP: error message
            TP-->>SP: original text (warning log)
        end
    end
    SP->>PAG: paginate_text on text to speak
```

Failure table. Every row ends with the original text and a warning. No row retries. `process` makes one request (`src-tauri/src/post_process/mod.rs:process`).

| Failure                                                    | Where                                     | Result                                         |
| ---------------------------------------------------------- | ----------------------------------------- | ---------------------------------------------- |
| No provider in the registry                                | `process`: `active_provider` returns none | Error: "No post-process provider configured"   |
| Key empty and base URL is not local                        | `process`                                 | Error: "API key is empty"                      |
| Model empty, or base URL empty                             | `process`                                 | Error: "model is empty" or "base URL is empty" |
| HTTP client build fails, or send fails (including timeout) | `process`                                 | Error with the provider label                  |
| Non-success HTTP status                                    | `process`                                 | Error with status and body                     |
| Reply does not parse                                       | `process`                                 | Error: "response parse failed"                 |
| No choices, or empty content                               | `process`                                 | Error: "returned empty content"                |
| Dramatize reply changes a word                             | `words_preserved`                         | Original text kept                             |

Timeout detail: `timeout_secs` bounds the whole request. Zero means no bound (`src-tauri/src/post_process/mod.rs:process`).

> Inferred: A slow provider that goes past `timeout_secs` produces the same fallback as any other error. The code path is the send error branch above. A live run has not checked this.

Engine gate: Dramatize runs only when the engine and model read tags (`src-tauri/src/commands/tts/helpers.rs:post_process_gate_for_effective`, `src-tauri/src/tts/catalog.rs:supports_emote_tags`). A blocked run logs at info. Feature-off and not-requested skips log nothing.

## Text map: spoken words back to copied words

Entry: `start_browser_reading` (`src-tauri/src/browser_bridge.rs:start_browser_reading`). `begin_trigger` builds the same map for double-copy readings (`src-tauri/src/browser_bridge.rs:begin_trigger`).

```mermaid
sequenceDiagram
    autonumber
    participant CO as Browser companion
    participant BB as start_browser_reading
    participant SAN as sanitize_text
    participant TM as text map align
    participant PAG as paginate_text
    participant SQ as speak_queued
    participant PP as post-process step
    CO->>BB: raw selection
    BB->>SAN: sanitize raw selection
    SAN-->>BB: spoken text
    BB->>TM: align raw and spoken
    TM-->>BB: word spans in both texts
    BB->>PAG: paginate spoken text
    PAG-->>BB: tiles with source spans and expected text
    BB->>SQ: speak spoken text
    SQ->>PP: run post-process step
    PP-->>SQ: text to speak (can differ from tiles)
    SQ->>PAG: paginate text to speak
    Note over BB,SQ: Tile text must match before captions and highlight apply
    BB-->>CO: highlight spans in raw selection
```

How the map works (`src-tauri/src/text_map.rs:align`):

- Words are runs of letters and digits. Punctuation is not a word (`src-tauri/src/text_map.rs:tokenize`).
- Each word gets a comparison key folded with the sanitizer's same-length rules (`src-tauri/src/sanitize/tts_normalize.rs:canonical_same_length`).
- Equal keys pair up. On a mismatch, `resync` looks for the next shared word pair. It skips up to 8 inserted spoken words and any number of deleted source words (`src-tauri/src/text_map.rs:resync`).
- A spoken word with no source word maps to the punctuation between its neighbours, if any (`src-tauri/src/text_map.rs:gap_before`).
- When no resync is found, the rest of the spoken text maps to the rest of the selection.

Click-to-seek runs the map in reverse. `spoken_offset_at_raw` finds the first spoken word that reaches the click offset (`src-tauri/src/text_map.rs:TextAlignment::spoken_offset_at_raw`). `source_span_utf16` maps a spoken span to a raw span (`src-tauri/src/text_map.rs:TextAlignment::source_span_utf16`). `widen_word_span` pulls in the punctuation next to the word (`src-tauri/src/text_map.rs:widen_word_span`).

Tile check: a fragment event applies only when its text equals the tile text (`src-tauri/src/browser_bridge.rs:BrowserSession::announce_audible`, near line 216). Caption events with other text are ignored (`src-tauri/src/browser_bridge.rs`, near line 733).

> Inferred: With automatic Dramatize on, the post-process step changes the text after the companion builds its tiles. The tile check then fails, and the companion skips highlights for that reading. The code path is the sequence above. A live browser run has not confirmed it.
