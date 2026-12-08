---
title: External control – data
owner: TBD
sources:
  - src-tauri/src/control_server.rs
  - src-tauri/src/speak_requests.rs
  - src-tauri/src/playback_signal.rs
  - src-tauri/src/config/trigger.rs
verified: deb7653
status: current
---

# External control – data

The control server keeps no database. Its state is in memory: the request registry, the last caption, and the waiters for playback end. The only value it writes to disk is the active profile's effect setting, through `POST /speak`.

## Address

| Setting            | Value                                                    | Code                              |
| ------------------ | -------------------------------------------------------- | --------------------------------- |
| Environment        | `COPYSPEECH_CONTROL_ADDR`, then `COPYSPEAK_CONTROL_ADDR` | `src-tauri/src/control_server.rs` |
| Default            | `127.0.0.1:43117`                                        | `src-tauri/src/control_server.rs` |
| Non-loopback value | Server does not start                                    | `src-tauri/src/control_server.rs` |

No config key sets the address or turns the server on or off.

## HTTP limits

| Limit                  | Value                                                 | Code                              |
| ---------------------- | ----------------------------------------------------- | --------------------------------- |
| Body size              | 200,000 bytes; larger bodies get 413                  | `MAX_BODY_BYTES`                  |
| Read and write timeout | 5 seconds                                             | `control_server.rs`               |
| Wait for playback end  | 600 seconds, then 200                                 | `control_server.rs`               |
| Seek range             | Non-zero, within 60,000 ms in either direction        | `MAX_SEEK_DELTA_MS`               |
| Request id             | 1 to 128 characters from `A-Z a-z 0-9 . _ : -`        | `src-tauri/src/speak_requests.rs` |
| Text length            | `trigger.max_text_length` characters, default 100,000 | `src-tauri/src/config/trigger.rs` |

## Requests

| Route          | Body fields                                                                         | Required                            |
| -------------- | ----------------------------------------------------------------------------------- | ----------------------------------- |
| `POST /speak`  | `text`, `engine`, `effect`, `post_process` (alias `condense`), `wait`, `request_id` | `text`                              |
| `POST /stop`   | `request_id`                                                                        | None. An empty body stops all audio |
| `POST /pause`  | `request_id`                                                                        | `request_id`                        |
| `POST /resume` | `request_id`                                                                        | `request_id`                        |
| `POST /seek`   | `request_id`, `delta_ms`                                                            | Both                                |
| `GET /status`  | None                                                                                | None                                |
| `GET /health`  | None                                                                                | None                                |

Unknown fields are ignored. The server reads `Content-Length` only. It does not read `Content-Type`.

## Responses

| Route                | Success body                               | Other outcomes                                                               |
| -------------------- | ------------------------------------------ | ---------------------------------------------------------------------------- |
| `/speak`             | `{"ok":true}`                              | `{"ok":true,"cancelled":true}` when the request was stopped                  |
| `/stop` (empty body) | `{"ok":true}`                              | None                                                                         |
| `/stop` (with id)    | `{"ok":true,"request_id","outcome"}`       | `outcome`: `preempted`, `cancelled`, `already_finished`, `already_cancelled` |
| `/pause`, `/resume`  | `{"ok":true,"request_id","outcome"}`       | `outcome`: `paused`, `resumed`, `not_playing`                                |
| `/seek`              | `{"ok":true,"request_id","outcome"}`       | `outcome`: `seeked`, `not_playing`                                           |
| `/status`            | Stored caption JSON, or `{"active":false}` | Caption is fresh for 4 seconds                                               |
| `/health`            | `{"ok":true,"app":"CopySpeech"}`           | None                                                                         |

Errors use `{"error":"..."}`. Status codes used: 200, 400, 404, 409, 413, 500.

- 400: missing headers, incomplete body, missing `text`, invalid `request_id`, invalid JSON.
- 404: unknown route, including any path with a query string.
- 409: duplicate `request_id` on `/speak`.
- 413: body above the size limit.
- 500: invalid `engine` or `effect`, or a synthesis or save failure.

## Headers

Responses carry `Content-Type: application/json`, `Content-Length`, and `Connection: close`.

`GET /status` adds `Access-Control-Allow-Origin: *`. The other routes add no CORS header.

## Request registry

`src-tauri/src/speak_requests.rs` tracks each `request_id`. It records the outcome when a request is preempted, cancelled, or finished. A repeated id gets 409 while its request is still registered. A cancelled id gets 200 `cancelled`.

## Caption signal

`src-tauri/src/playback_signal.rs` holds the last caption frame sent by `report_playback_caption`. A frame older than 4 seconds counts as inactive. The frontend sends an inactive marker when playback ends.

## Config writes

Only `POST /speak` writes config, and only when `engine` or `effect` is set:

- The active profile's effect toggles and active effect name change.
- The config saves on every request with `effect` or `engine`, including `engine`-only requests.

The `engine` field is validated and then discarded. The `profile` and `persist_selection` fields, if sent, are ignored.

## See also

[Flows](flows.md) · [States](states.md) · [README](README.md)
