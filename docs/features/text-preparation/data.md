---
title: Text preparation – data model
owner: TBD
sources:
  - src-tauri/src/config/sanitization.rs
  - src-tauri/src/config/post_process.rs
  - src-tauri/src/config/tts.rs
  - src-tauri/src/config/mod.rs
  - src-tauri/src/pagination.rs
  - src-tauri/src/emote.rs
  - src-tauri/src/text_map.rs
  - src-tauri/src/post_process/mod.rs
  - src-tauri/src/commands/tts/synthesis.rs
  - src/lib/components/settings/post-process-settings.svelte
  - src/lib/components/settings/post-process-templates.ts
  - src/lib/components/settings/sanitization-settings.svelte
  - src/lib/components/settings/advanced-settings.svelte
  - src/lib/components/settings/pagination-settings.svelte
  - src/lib/components/quick-settings.svelte
verified: deb7653
status: current
---

# Text preparation – data model

This feature stores no database rows. Its settings are JSON fields in `config.json`. `AppConfig` holds `sanitization`, `pagination`, and `post_process` (`src-tauri/src/config/mod.rs:AppConfig`). Each profile holds its own `post_process` block (`src-tauri/src/config/tts.rs:ProfilePostProcess`). Writes go through `set_config` and `config::save` ([configuration](../../operations/config.md#config-file)).

```mermaid
erDiagram
    APP_CONFIG ||--|| SANITIZATION : has
    APP_CONFIG ||--|| PAGINATION : has
    APP_CONFIG ||--|| POST_PROCESS : has
    SANITIZATION ||--|| MARKDOWN : has
    SANITIZATION ||--|| TTS_NORMALIZATION : has
    POST_PROCESS ||--o{ PROVIDER : lists
    POST_PROCESS ||--o{ TEMPLATE : lists
    PROFILE ||--|| PROFILE_POST_PROCESS : has
    PROFILE_POST_PROCESS }o--o| TEMPLATE : selects
```

## Sanitization

Source: `src-tauri/src/config/sanitization.rs:SanitizationConfig`, `MarkdownSanitizationConfig`, `TtsNormalizationConfig`.

| Field                                    | Type | Default | Meaning                                                                                                                                                                             | Valid values    | Written by                                             |
| ---------------------------------------- | ---- | ------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------- | ------------------------------------------------------ |
| `sanitization.enabled`                   | bool | `true`  | Turns the sanitizer on. Off returns the text unchanged (`src-tauri/src/sanitize/mod.rs:sanitize_text`).                                                                             | `true`, `false` | Sanitization settings (`sanitization-settings.svelte`) |
| `sanitization.markdown.enabled`          | bool | `true`  | Turns the markdown pass on (`src-tauri/src/sanitize/markdown.rs:strip_markdown`).                                                                                                   | `true`, `false` | Advanced settings (`advanced-settings.svelte`)         |
| `markdown.strip_headers`                 | bool | `true`  | Removes `#` markers. Adds a period to headers that lack end punctuation.                                                                                                            | `true`, `false` | Advanced settings (`advanced-settings.svelte`)         |
| `markdown.strip_code_blocks`             | bool | `true`  | Removes fenced code blocks, text included.                                                                                                                                          | `true`, `false` | Advanced settings (`advanced-settings.svelte`)         |
| `markdown.strip_inline_code`             | bool | `false` | Removes inline code spans, text included.                                                                                                                                           | `true`, `false` | Advanced settings (`advanced-settings.svelte`)         |
| `markdown.strip_links`                   | bool | `true`  | Keeps link text and drops the URL.                                                                                                                                                  | `true`, `false` | Advanced settings (`advanced-settings.svelte`)         |
| `markdown.strip_bold_italic`             | bool | `false` | Removes `*` and `_` emphasis markers. Off keeps them, because some engines read them as emphasis (`src-tauri/src/config/sanitization.rs:MarkdownSanitizationConfig`).               | `true`, `false` | Advanced settings (`advanced-settings.svelte`)         |
| `markdown.strip_lists`                   | bool | `true`  | Removes list markers. Adds a period to items that lack end punctuation.                                                                                                             | `true`, `false` | Advanced settings (`advanced-settings.svelte`)         |
| `markdown.strip_blockquotes`             | bool | `true`  | Removes `>` markers.                                                                                                                                                                | `true`, `false` | Advanced settings (`advanced-settings.svelte`)         |
| `sanitization.tts_normalization.enabled` | bool | `true`  | Turns on the TTS normalize pass. Off skips URL and citation removal, Unicode folding, symbol and unit expansion, and glyph removal (`src-tauri/src/sanitize/mod.rs:sanitize_text`). | `true`, `false` | Advanced settings (`advanced-settings.svelte`)         |

## Pagination

Source: `src-tauri/src/config/sanitization.rs:PaginationConfig`.

| Field                      | Type | Default | Meaning                                                                                                                                          | Valid values and units                                                                                 | Written by                                                                                |
| -------------------------- | ---- | ------- | ------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------- |
| `pagination.enabled`       | bool | `true`  | Off returns the whole text as one fragment (`src-tauri/src/pagination.rs:paginate_text`).                                                        | `true`, `false`                                                                                        | Pagination settings (`pagination-settings.svelte`). The "Disabled" option writes `false`. |
| `pagination.fragment_size` | u32  | `600`   | Largest fragment budget. Budgets start at 150 characters and double until they reach this value (`src-tauri/src/pagination.rs:fragment_budget`). | Any `u32` in config. The UI offers 200 to 2000 in steps of 200. Units: characters (`chars().count()`). | Pagination settings                                                                       |

## Post-process (global)

Source: `src-tauri/src/config/post_process.rs:PostProcessConfig`.

| Field                               | Type           | Default                                                                              | Meaning                                                                                                                                                                                                                                  | Valid values and units                                                          | Written by                                             |
| ----------------------------------- | -------------- | ------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------- | ------------------------------------------------------ |
| `post_process.enabled`              | bool           | `false`                                                                              | Master switch. Every run needs it (`src-tauri/src/post_process/mod.rs:post_process_skip_reason_for_profile`).                                                                                                                            | `true`, `false`                                                                 | Advanced settings (`advanced-settings.svelte`)         |
| `post_process.provider_id`          | string         | `"groq"`                                                                             | Active provider id. A dangling id falls back to the first provider (`normalize`).                                                                                                                                                        | An `id` in `providers`                                                          | Post-process settings                                  |
| `post_process.providers[]`          | list           | Six presets (`src-tauri/src/config/post_process.rs:default_providers`)               | Provider registry. Each entry has `id`, `label`, `base_url`, `api_key`, and `model`.                                                                                                                                                     | Entries as listed below                                                         | Post-process settings                                  |
| `providers[].base_url`              | string         | Per preset                                                                           | OpenAI-compatible root with no `/chat/completions` suffix. The request adds that suffix (`src-tauri/src/post_process/mod.rs:process`).                                                                                                   | Non-empty at run time. An empty value fails the run.                            | Post-process settings                                  |
| `providers[].api_key`               | string, secret | `""`                                                                                 | Bearer key for the provider. `POST_PROCESS_API_KEY` replaces it when set ([configuration](../../operations/config.md#environment-variables)). Local endpoints run without a key (`src-tauri/src/post_process/mod.rs:is_local_provider`). | Any string.                                                                     | Post-process settings                                  |
| `providers[].model`                 | string         | Per preset                                                                           | Model id sent in the request.                                                                                                                                                                                                            | Non-empty at run time. An empty value fails the run.                            | Post-process settings                                  |
| `post_process.templates[]`          | list           | `dramatize` and `concise` (`src-tauri/src/config/post_process.rs:builtin_templates`) | Prompt library. Each entry has `id`, `name`, `class`, and `prompt`.                                                                                                                                                                      | Entries as listed below. Missing builtins are added back on load (`normalize`). | Post-process settings. Builtins come from the backend. |
| `templates[].class`                 | enum           | `preserve` for Dramatize, `rewrite` for Concise and new templates                    | `preserve`: keeps every word, runs only on tag-reading engines, and gets a word check. `rewrite`: can change words and runs on any engine.                                                                                               | `preserve`, `rewrite` (lowercase in JSON)                                       | Post-process settings (class select)                   |
| `templates[].prompt`                | string         | Builtin text. Empty for new templates.                                               | Prompt sent to the model. `${output}` marks where the text goes. Without the marker, the text follows the prompt after a blank line (`src-tauri/src/post_process/mod.rs:build_prompt`).                                                  | Any string. An empty prompt sends the bare text.                                | Post-process settings                                  |
| `post_process.active_template_id`   | string         | `"dramatize"`                                                                        | Selected template. A dangling id falls back to `dramatize`, then the first entry (`normalize`).                                                                                                                                          | An `id` in `templates`                                                          | Post-process settings                                  |
| `post_process.min_chars`            | integer        | `0`                                                                                  | Automatic runs skip shorter text. Explicit requests skip this check (`post_process_skip_reason_for_profile`).                                                                                                                            | Integer, 0 or more. The UI clamps at 0. Units: characters.                      | Post-process settings                                  |
| `post_process.require_request_flag` | bool           | `false`                                                                              | On: automatic runs stop. Only explicit requests run (`post_process_requested_for_profile`).                                                                                                                                              | `true`, `false`                                                                 | Post-process settings                                  |
| `post_process.timeout_secs`         | integer        | `5`                                                                                  | Limit for one provider request, from start to finish. Zero turns the limit off (`src-tauri/src/config/post_process.rs:default_timeout_secs`).                                                                                            | Non-negative integer. Units: seconds.                                           | No settings control. Edit `config.json`.               |

Legacy fields `post_process.prompt`, `post_process.api_key`, and `post_process.model` are read once and folded into `templates` and `providers` (`normalize`). Once folded, they are not written back (`skip_serializing_if`).

## Profile post-process

Source: `src-tauri/src/config/tts.rs:ProfilePostProcess`. The profile itself belongs to [settings and profiles](../settings-profiles/README.md). This feature reads these two fields.

| Field                                            | Type           | Default | Meaning                                                                                                                                       | Valid values            | Written by                                                                                            |
| ------------------------------------------------ | -------------- | ------- | --------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------- | ----------------------------------------------------------------------------------------------------- |
| `tts.profiles[].post_process.enabled`            | bool           | `false` | Automatic runs need this on, with the global switch. Explicit requests skip it (`post_process_requested_for_profile`).                        | `true`, `false`         | Quick settings Dramatize switch (`quick-settings.svelte`), profile manager (`profile-manager.svelte`) |
| `tts.profiles[].post_process.active_template_id` | string or null | `null`  | Template for this profile. Used only when it names an existing template (`src-tauri/src/commands/tts/synthesis.rs:post_process_for_profile`). | Template `id` or `null` | Profile manager (`profile-manager.svelte`)                                                            |

## Fixed limits (code, not stored)

These values shape the output. They are not settings.

| Name                       | Value                | Meaning                                                                            | Code                                                   |
| -------------------------- | -------------------- | ---------------------------------------------------------------------------------- | ------------------------------------------------------ |
| `FIRST_FRAGMENT_CHARS`     | 150 characters       | First fragment budget. `should_paginate` checks text longer than the first budget. | `src-tauri/src/pagination.rs:FIRST_FRAGMENT_CHARS`     |
| `MIN_FIRST_FRAGMENT_CHARS` | 40 characters        | A shorter first fragment takes the next sentence.                                  | `src-tauri/src/pagination.rs:MIN_FIRST_FRAGMENT_CHARS` |
| `TOKEN_HARD_CAP`           | 4096 characters      | Longest unbreakable token kept whole. Longer tokens are hard-split.                | `src-tauri/src/pagination.rs:TOKEN_HARD_CAP`           |
| Emote tag content          | 1 to 64 UTF-16 units | Content between `[` and `]` (or `<` and `>`). No newline and no nesting.           | `src-tauri/src/emote.rs:scan_tag_spans`                |
| `MAX_INSERTED_WORDS`       | 8 words              | Most spoken words the aligner inserts for one source run.                          | `src-tauri/src/text_map.rs:MAX_INSERTED_WORDS`         |

## Fragment record

`TextFragment` is an in-memory record, not stored. Fields: `text`, `index`, `total`, `source_start`, and `source_end`. The last two are UTF-16 offsets into the text that was paginated (`src-tauri/src/pagination.rs:TextFragment`). The browser companion reads them to build its tiles (`src-tauri/src/browser_bridge.rs:start_browser_reading`).

## Open questions

- Field ownership: move the profile `post_process` block under this feature, or keep it with profiles? (owner: TBD)
- `post_process.timeout_secs` has no settings control. Add one? (owner: TBD)
- Default `min_chars`: the backend uses 0 (`src-tauri/src/config/post_process.rs:default_min_chars`), and the Play page mock uses 200 (`src/lib/components/play-page.svelte`). Which default is right? (owner: TBD)
