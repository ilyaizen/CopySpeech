---
title: External control – states
owner: TBD
sources:
  - src-tauri/src/speak_requests.rs
  - src-tauri/src/control_server.rs
  - src-tauri/src/playback_signal.rs
verified: deb7653
status: current
---

# External control – states

## Request

Each `request_id` moves through these states in the registry.

```mermaid
stateDiagram-v2
    [*] --> Registered: POST /speak
    Registered --> Audible: first audio plays
    Registered --> Cancelled: POST /stop with id
    Audible --> Finished: playback ends
    Audible --> Cancelled: POST /stop with id
    Registered --> Finished: synthesis ends with no audio
    Finished --> [*]
    Cancelled --> [*]
```

| State      | Meaning                                           | Code                |
| ---------- | ------------------------------------------------- | ------------------- |
| Registered | Id is reserved. Synthesis has not produced audio. | `speak_requests.rs` |
| Audible    | Audio plays. A `wait: false` speak answers here.  | `control_server.rs` |
| Finished   | Playback ended.                                   | `speak_requests.rs` |
| Cancelled  | A stop with the id arrived.                       | `speak_requests.rs` |

A stop that arrives before its speak registers answers `preempted`. A duplicate id while the request is registered gets 409. A stop for an id that already ended returns `already_finished` or `already_cancelled`.

## Caption signal

- **Active:** a caption frame arrived in the last 4 seconds. `GET /status` returns it.
- **Inactive:** no frame, the last frame is older than 4 seconds, or the playback store sent an inactive marker. `GET /status` returns `{"active":false}`.

## Server

- **Listening:** the server bound the address at launch.
- **Not running:** the address was not loopback, or the bind failed. The server logs the reason. It does not retry, and no setting restarts it.

## See also

[Flows](flows.md) · [Data](data.md) · [README](README.md)
