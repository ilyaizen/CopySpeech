---
title: Engines – flows
owner: TBD
sources:
  - src-tauri/src/tts/local_daemon.rs
  - src-tauri/src/tts/cli.rs
  - src-tauri/src/tts/stream.rs
  - src-tauri/src/tts/edge.rs
  - src-tauri/src/tts/openai.rs
  - src-tauri/src/tts/elevenlabs.rs
  - src-tauri/src/tts/http.rs
  - src-tauri/src/commands/tts/synthesis.rs
  - src-tauri/src/commands/tts/helpers.rs
  - scripts/engines/**
  - scripts/lib/copyspeech_wrapper_common.py
verified: deb7653
status: current
---

# Engines – flows

Four flows cover synthesis: the local daemon, the one-shot CLI, cloud providers, and Edge-TTS. Each flow shows the failure paths as coded. The lifecycle of the daemon and the cooldown live in [states](states.md).

## Local daemon synthesis (streaming)

A local engine with a warm daemon streams PCM. The wrapper speaks protocol v2 on stdin and stdout. Source: `local_daemon.rs` `try_stream`, `read_header`, `read_item`; wrapper `serve` in `scripts/engines/copyspeech-kokoro.py` (other wrappers follow the same shape).

```mermaid
sequenceDiagram
    autonumber
    participant Synth as synthesis.rs
    participant Cli as CliTtsBackend
    participant Pool as Daemon pool
    participant Rd as Reader thread
    participant W as Wrapper process
    Synth->>Cli: synthesize_streaming with text and voice
    Cli->>Pool: take lease and try_stream
    alt pooled daemon with same key and not busy
        Pool->>W: stdin line with JSON text field
        W-->>Pool: header with ok true, sample rate, channels, bits
        alt header is an error or read fails
            Pool->>Pool: drop daemon and kill process
            Pool-->>Cli: no stream
            Cli->>Cli: run one-shot instead
        else header ok
            Pool-->>Cli: ChunkStream with format
            Cli-->>Synth: ChunkStream
            Pool->>Rd: hand daemon to reader thread
            loop each chunk
                W-->>Rd: optional captions frame
                W-->>Rd: chunk frame with byte count
                W-->>Rd: raw PCM bytes of that count
                Rd-->>Synth: Pcm or Captions item
                Synth->>Synth: emit audio-stream-chunk event
            end
            alt end frame
                W-->>Rd: end frame
                Rd->>Pool: daemon back in pool, idle clock starts
            else error frame or read failure
                W-->>Rd: error frame with ok false
                Rd-->>Synth: Failed item
                Rd->>Pool: drop daemon and kill process
            else consumer dropped on abort
                Synth--xRd: receiver closed
                Rd->>Pool: drop daemon and kill process
            end
        end
    else no pooled daemon for this key
        Pool-->>Cli: no stream
        Cli->>Cli: run one-shot instead
    end
```

Failure paths as coded:

- Header failure before any audio: the daemon drops and the caller runs one-shot. Nothing reaches the user as an error.
- Error frame or read failure mid-stream: `drain_chunk_stream` returns "Streaming synthesis failed mid-stream". Playback stops for that reading.
- Caption frames that fail validation become `ClearCaptions`. Audio keeps playing (`read_item`).
- A frame that mixes captions with other keys is an error, because it could own PCM bytes (`read_item`).

## One-shot CLI synthesis (batch)

This flow runs when no warm daemon matches, or when the engine has no wrapper. Source: `cli.rs` `synthesize_with_captions`, `build_args`, `SynthesisFiles`, `kill_active_process`.

```mermaid
sequenceDiagram
    autonumber
    participant Synth as synthesis.rs
    participant Cli as CliTtsBackend
    participant Pool as Daemon pool
    participant Tmp as Temp folder
    participant P as Engine command
    Synth->>Cli: synthesize_with_captions with text and voice
    Cli->>Pool: try daemon first, only for wrapper engines
    Note over Cli,Pool: Third-party commands skip the daemon
    Cli->>Pool: take lease and retire idle daemons
    Cli->>Tmp: create copyspeech-tts folder and write input.txt
    Cli->>P: spawn command with placeholders filled
    Note over Cli,P: Process id stored so abort can kill the tree
    P->>Tmp: write out.wav and optional captions sidecar
    P-->>Cli: exit status and stderr
    alt exit status not success
        Cli->>Cli: map Piper or Kokoro message, else exit code and stderr
        Cli-->>Synth: CommandFailed
    else exit ok
        alt output file missing or empty
            Cli-->>Synth: OutputNotFound
        else output present
            Cli->>Tmp: read WAV bytes and sidecar captions
            Cli->>Tmp: folder removed on drop
            Cli->>Pool: prewarm same engine unless preview or aborted
            Cli-->>Synth: SpeechAudio with bytes and captions
        end
    end
```

Notes as coded:

- Every one-shot run calls `retire_idle` first. That drops idle daemons of all engines, not only this one.
- A successful run warms the engine again for the next utterance. A preview or an aborted reading skips the warm-up.
- The one-shot path runs under the same lease as the daemon path.
- Health checks for Python engines use the same one-shot path. Local Setup tests use `one_shot()` (`commands/tts/health.rs` `test_local_engine`).

## Cloud synthesis (batch, with retry)

Batch synthesis retries transient failures. Source: `commands/tts/synthesis.rs` `synthesize_async`, `retry_synthesis`, `transient_synthesis_error`; provider modules such as `tts/openai.rs` and `tts/elevenlabs.rs`.

```mermaid
sequenceDiagram
    autonumber
    participant Synth as synthesis.rs
    participant Retry as Retry loop
    participant B as Cloud backend
    participant API as Cloud API
    Synth->>Retry: synthesize_async with abort scope
    loop up to three attempts
        Retry->>B: blocking call to synthesize with captions
        B->>API: HTTPS POST with key header, no client timeout
        alt success status with body
            API-->>B: audio bytes
            B-->>Retry: Ok
            Retry-->>Synth: Ok
        else error status
            API-->>B: status and body text
            B-->>Retry: error with status and body
            alt last attempt, retry refused, or not transient
                Retry-->>Synth: Err
                Synth->>Synth: report section failure as reading-failed event
            else transient failure
                Retry->>Retry: wait 500 ms then 1000 ms, check abort every 50 ms
            end
        else transport failure
            API-->>B: connection error or timeout
            B-->>Retry: Request failed with source chain
            Retry->>Retry: transient when text matches timeout or error sending request
        end
    end
```

Rules as coded:

- Up to three attempts. The first attempt plus two retries.
- Retry only when the message names HTTP or status and carries 429, 500, 502, 503, or 504. Or when the message matches a listed phrase, such as "timed out" or "connection reset".
- Edge sets a refused flag on 403 or 429. Edge then blocks retry (`failure_is_final`).
- Abort during a wait returns "Reading cancelled". The batch path then returns empty audio, not an error.
- ElevenLabs maps HTTP 402 and paid-plan codes to a plan message. That message is not transient (`elevenlabs.rs` `synthesize_with_captions`).
- Synthesis clients use `reqwest::Client::new()` with no timeout. Voice lists use `VOICE_LIST_TIMEOUT` (20 s, `http.rs`). The HTTP engine uses its profile `timeout_secs`, default 60 (`http.rs` `synthesize`).

## Cloud synthesis (streaming)

Streaming starts when the backend claims `supports_streaming` and `runtime_ready`. Source: `synthesis.rs` `synthesize_streaming_and_emit`, `drain_chunk_stream`, `allows_streaming_playback`. Claims: OpenAI (only `gpt-4o-mini-tts` models), ElevenLabs, Google, Fish, Cartesia.

```mermaid
sequenceDiagram
    autonumber
    participant Synth as synthesis.rs
    participant B as Cloud backend
    participant API as Cloud API
    Synth->>B: synthesize_streaming on a blocking thread
    B->>API: HTTPS POST for a streaming request, no client timeout
    alt stream does not open
        API-->>B: error status or transport error
        B-->>Synth: Err, nothing played
    else stream opens
        loop each provider frame
            API-->>B: audio bytes or alignment
            B-->>Synth: Pcm or Captions item
            Synth->>Synth: emit audio-stream-chunk unless aborted
        end
        alt channel closes with audio
            B-->>Synth: end of stream
            Synth->>Synth: emit final marker and WAV copy
        else error item mid stream
            B-->>Synth: Failed reason
            Synth-->>Synth: streaming failed mid-stream error
        else no audio at all
            Synth-->>Synth: produced no audio error
        end
    end
```

Rules as coded:

- The streaming path does not retry. `synthesize_async` is the only caller of `retry_synthesis`.
- `drain_chunk_stream` checks abort only between chunks. It then waits on a blocking receive.
- Streaming is off for effects that need the whole buffer, and for playback speeds other than 1.0 (`allows_streaming_playback`).

## Edge-TTS request

Edge-TTS runs the pinned client through uv for each request. Source: `tts/edge.rs` `EdgeTtsBackend::request`, `parse_failure`, `safe_failure`, `wait_for_slot`.

```mermaid
sequenceDiagram
    autonumber
    participant Synth as synthesis.rs
    participant E as Edge backend
    participant CD as Shared cooldown
    participant UV as uv run edge-tts 7.3.1
    participant MS as Microsoft Read Aloud
    Synth->>E: synthesize with captions
    E->>E: wait up to 30 s for the request lock
    alt lock not free in time
        E-->>Synth: Edge is busy
    else lock held
        E->>CD: wait until cooldown clears, within 30 s
        alt budget spent
            E-->>Synth: Edge is cooling down
        else clear
            E->>E: write input file and remove old output
            E->>CD: reserve one second spacing
            E->>UV: spawn with pinned client and embedded script
            UV->>MS: Read Aloud WebSocket request
            alt exit ok and file present
                UV-->>E: MP3 file and captions sidecar
                E->>CD: reset strikes
                E-->>Synth: audio bytes
            else exit failed
                UV-->>E: stderr with edge-error JSON line
                opt HTTP 429
                    E->>CD: extend cooldown from Retry-After or ladder
                end
                opt HTTP 403 or 429
                    E->>E: set refused flag
                end
                E-->>Synth: CommandFailed with a safe message
            end
        end
    end
```

Rules as coded:

- Only the last `[edge-error]` line in stderr counts. Other stderr text stays out of the UI.
- The UI message comes from a fixed table (`safe_failure`), not from stderr.
- Health checks run a real one-word request. They wait for the cooldown too (`EdgeTtsBackend::health_check`).
- The retry layer skips retry after a refused request (see the batch flow).

## Known gaps

- No request timeout exists on cloud synthesis clients. A stalled provider can hold a reading until the OS gives up. Open question below.
- `ChunkStream::recv_timeout` has no caller outside tests (`tts/stream.rs`). Its comment says consumers use it to enforce an idle timeout. The streaming path blocks on `recv` instead.
- > Inferred: abort during a stalled cloud stream takes effect only after the next chunk or the end of the stream. `drain_chunk_stream` checks the abort flag only between chunks.
- The Piper health check looks in another folder from the one the wrapper reads. See [data](data.md#known-mismatches).

## Open questions

- Does cloud synthesis need a request timeout, and what value? (owner: engineering)
- Does abort need to interrupt a blocked stream receive? (owner: engineering)
- Does the Edge-TTS request need a total timeout beyond the 30 s wait budget? (owner: engineering)

## See also

[Overview](README.md) · [Data](data.md) · [States](states.md) · [Engine matrix](../../engines.md) · [Glossary](../../glossary.md)
