#!/usr/bin/env python3
"""CLI wrapper for TontaubeV1.1 Flash (English, one voice: Marcus).

Reads text (inline or from a file), synthesizes it, and writes a 24 kHz mono WAV
file. Kept stable so CopySpeech's args_template never changes when upstream shifts.

Invoked by CopySpeech via:
    uv run --project {engine_dir}/tontaube-flash python {engine_dir}/tontaube-flash/scripts/copyspeech-tontaube-flash.py \\
        --text-file {input} --voice {voice} --output {output} [--speed 1.0] [--device cuda]

With --serve the model stays in RAM and the wrapper speaks protocol v2
(see src-tauri/src/tts/local_daemon.rs): READY 2, then one JSON request per stdin
line answered with a format header, PCM chunk frames, and an end frame. Stdin EOF
ends the process.

Engines (both pinned, see tontaube_assets.py):
  * cpu  - prebuilt native engine (int4 backbone, int8 decoder). Windows x86_64,
           Linux x86_64, Linux arm64, macOS Apple silicon. No GPU, no PyTorch.
  * cuda - upstream GPU engine (PyTorch + Triton, int4). NVIDIA GPU, Windows or
           Linux x86_64. There is NO fallback: without a working CUDA runtime the
           request fails with an error instead of running on the CPU.

Redraws: the engine may redraw audio nobody has played yet (a pitch-jump fix).
It can only replace audio at or after the boundary that upstream's AppendOnly
reports (the audio released so far).
  * --serve (streaming): AppendOnly holds audio back until it is final, using
    the player's real-time clock, so this wrapper only ever appends.
  * --output (one WAV): nobody plays while the engine runs, so AppendOnly holds
    everything until the end (hold=None). The boundary stays at 0, so the engine
    can redraw any spot.
The engine reads the whole text at once and cuts it into chunks itself.

Captions: opt-in estimate with --captions. The wrapper maps the verbalized
spoken words back to original text spans, then estimates times across the
measured audio duration. Daemon captions arrive only after synthesis finishes;
they do not provide live word timings. CopySpeech does not enable this flag yet.

Speed: accepted and ignored. The engine has no speaking-rate control.

Licensing: code and weights Apache-2.0 (NOTICE files ship beside them). Do not
use the voice to impersonate people or to mislead; disclose synthetic speech
where listeners could take it for a recording of a person.
"""

import argparse
import contextlib
import difflib
import json
import math
import os
import re
import sys
import unicodedata
import wave
from pathlib import Path

SAMPLE_RATE = 24000
VOICE = "Marcus"
DEFAULT_ENGINE_DIR = Path(__file__).resolve().parents[1]


def _force_utf8_mode() -> None:
    """Re-exec with -X utf8 on Windows when UTF-8 mode is off.

    Protocol JSON arrives on stdin, and upstream code reads files with bare
    read_text(). Both default to the locale codepage (cp1252) on Windows. Check
    the env first so the re-exec happens once.
    """
    if os.name != "nt" or sys.flags.utf8_mode or os.environ.get("PYTHONUTF8") == "1":
        return
    import subprocess

    os.environ["PYTHONUTF8"] = "1"
    result = subprocess.run(
        [sys.executable, "-X", "utf8", str(Path(__file__).resolve()), *sys.argv[1:]],
    )
    sys.exit(result.returncode)


def read_text(args) -> str:
    if args.text_file:
        return Path(args.text_file).read_text(encoding="utf-8")
    if args.text:
        return args.text
    print("ERROR: provide --text or --text-file", file=sys.stderr)
    sys.exit(2)


def resolve_voice(name: str) -> str:
    if name.strip().lower() != VOICE.lower():
        raise ValueError(f"unknown voice {name!r}: Tontaube Flash has one voice, {VOICE}")
    return VOICE


def has_readable_text(text: str) -> bool:
    """True when the text holds a Latin letter or a digit.

    The front end drops characters it cannot read. Text in another script then
    leaves only punctuation, and the model babbles a second or two of noise
    instead of failing, so such text is refused up front.
    """
    return any(
        char.isdigit() or (char.isalpha() and unicodedata.name(char, "").startswith("LATIN"))
        for char in text
    )
_WORD_TOKEN = re.compile(r"(?u)\b\w+\b")


def utf16_len(text: str) -> int:
    """Count UTF-16 code units, the offset unit used by CopySpeech captions."""
    return len(text.encode("utf-16-le")) // 2


def _word_key(word: str) -> str:
    return "".join(char for char in word.casefold() if char.isalnum())


def spoken_caption_units(text: str, spoken: str) -> list[tuple[int, int, int]] | None:
    """Map spoken phrases to original spans and return their spoken weights.

    Unique unchanged words act as anchors. Text between anchors maps as one
    phrase, so number/date expansions cannot shift later original-text offsets.
    An inserted spoken phrase with no source span makes the whole map unsafe.
    """
    original = [(m.group(), m.start(), m.end()) for m in _WORD_TOKEN.finditer(text)]
    said = [(m.group(), m.start(), m.end()) for m in _WORD_TOKEN.finditer(spoken)]
    if not original or not said:
        return None

    source_keys = [_word_key(word) for word, _, _ in original]
    spoken_keys = [_word_key(word) for word, _, _ in said]
    source_counts = {key: source_keys.count(key) for key in set(source_keys)}
    spoken_counts = {key: spoken_keys.count(key) for key in set(spoken_keys)}
    source_unique = [(i, key) for i, key in enumerate(source_keys)
                     if source_counts[key] == 1 and spoken_counts.get(key) == 1]
    spoken_unique = [(i, key) for i, key in enumerate(spoken_keys)
                     if spoken_counts[key] == 1 and source_counts.get(key) == 1]
    matcher = difflib.SequenceMatcher(
        a=[key for _, key in source_unique],
        b=[key for _, key in spoken_unique],
        autojunk=False,
    )
    anchors = [
        (source_unique[i + offset][0], spoken_unique[j + offset][0])
        for i, j, size in matcher.get_matching_blocks()
        for offset in range(size)
    ]

    units: list[tuple[int, int, int]] = []
    source_cursor = spoken_cursor = 0
    for source_index, spoken_index in [*anchors, (len(original), len(said))]:
        source_gap = original[source_cursor:source_index]
        spoken_gap = said[spoken_cursor:spoken_index]
        if spoken_gap:
            if not source_gap:
                return None
            units.append((
                source_gap[0][1],
                source_gap[-1][2],
                sum(len(word) for word, _, _ in spoken_gap),
            ))
        if source_index < len(original):
            word, start, end = original[source_index]
            spoken_word = said[spoken_index][0]
            units.append((start, end, len(spoken_word)))
            source_cursor = source_index + 1
            spoken_cursor = spoken_index + 1
    return units or None


def estimate_captions(text: str, spoken: str, duration_ms: float) -> dict | None:
    """Build estimated phrase timings over the exact measured audio duration."""
    if not duration_ms > 0 or not math.isfinite(duration_ms):
        return None
    units = spoken_caption_units(text, spoken)
    if not units:
        return None

    total_weight = sum(weight for _, _, weight in units)
    if total_weight <= 0:
        return None
    cursor_ms = 0.0
    text_units = 0
    text_cursor = 0
    words = []
    for index, (start, end, weight) in enumerate(units):
        text_units += utf16_len(text[text_cursor:start])
        text_start = text_units
        text_units += utf16_len(text[start:end])
        text_end = text_units
        text_cursor = end
        start_ms = cursor_ms
        cursor_ms = (
            duration_ms
            if index == len(units) - 1
            else cursor_ms + duration_ms * weight / total_weight
        )
        words.append({
            "text_start": text_start,
            "text_end": text_end,
            "start_ms": start_ms,
            "end_ms": cursor_ms,
        })
    return {"text": text, "words": words}


def pcm16(samples) -> bytes:
    """float32 in [-1, 1] -> signed 16-bit little-endian PCM bytes.

    CopySpeech's player only accepts 16-bit samples, so the conversion belongs here.
    """
    import numpy as np

    clipped = np.clip(np.asarray(samples, dtype=np.float32), -1.0, 1.0)
    return (clipped * 32767.0).astype("<i2").tobytes()


def claim_protocol_stdout():
    """Return a binary stream on the ORIGINAL stdout; send everything else to stderr.

    Third-party and native code can print to fd 1 and would desync the framing.
    Duplicating fd 1 for the protocol and pointing fd 1 at stderr covers Python
    prints and C-level writes alike.
    """
    sys.stdout.flush()
    protocol_fd = os.dup(1)
    os.dup2(2, 1)
    sys.stdout = sys.stderr
    return os.fdopen(protocol_fd, "wb")


def load_engine(engine_dir: Path, device: str, threads: int | None):
    """Return a ready engine. Every file is checked against its pin first.

    Caches stay inside the engine dir: upstream's library cache, and Triton's
    kernel cache for CUDA. Nothing may print to stdout before the handshake.
    """
    sys.path.insert(0, str(Path(__file__).resolve().parent))
    import tontaube_assets as assets

    gpu = device == "cuda"
    cache = assets.cache_dir(engine_dir)
    os.environ["TONTAUBE_CACHE_DIR"] = str(cache)
    os.environ["TRITON_CACHE_DIR"] = str(cache / "triton")
    os.environ["HF_HUB_OFFLINE"] = "1"

    key = assets.host_key()
    if gpu:
        assets.check_gpu_platform(key)
    upstream = assets.verify_upstream(engine_dir, gpu)
    weights = assets.verify_weights(engine_dir, gpu)
    cpu_library = assets.verify_library(engine_dir, "cpu")
    text_library = assets.verify_library(engine_dir, "text") if gpu else None

    sys.path.insert(0, str(upstream))
    with contextlib.redirect_stdout(sys.stderr):
        if gpu:
            import torch

            if not torch.cuda.is_available():
                raise RuntimeError(
                    f"--device cuda but PyTorch {torch.__version__} sees no CUDA device; "
                    "re-run the Tontaube installer with -Cuda (no CPU fallback)"
                )
            import flash.common.frontend as frontend

            frontend.text_library = lambda: text_library
            from flash.gpu.engine import Engine

            engine = Engine("int4", weights=str(weights), sample_rate=SAMPLE_RATE)
            print(
                f"engine: cuda {torch.cuda.get_device_name(0)}, torch {torch.__version__}, int4",
                file=sys.stderr,
                flush=True,
            )
            # Not an ONNX provider: a distinct name keeps log parsers honest.
            print("providers: ['TontaubeCUDA']", file=sys.stderr, flush=True)
        else:
            import flash.cpu.engine as cpu_engine

            cpu_engine.engine_library = lambda: cpu_library
            engine = cpu_engine.Engine(
                weights=str(weights), sample_rate=SAMPLE_RATE, threads=threads
            )
            print(
                f"engine: cpu {engine.info['threads']} threads, "
                f"kernels {engine.info.get('kernels')}, int4",
                file=sys.stderr,
                flush=True,
            )
            print("providers: ['TontaubeCPU']", file=sys.stderr, flush=True)
    if engine.sample_rate != SAMPLE_RATE:
        raise RuntimeError(f"engine runs at {engine.sample_rate} Hz, expected {SAMPLE_RATE}")
    return engine


def stream(
    engine,
    text: str,
    *,
    realtime: bool = True,
    spoken_text: str | None = None,
):
    """Yield PCM bytes (16-bit LE, 24 kHz, mono).

    realtime=True (the daemon): a player starts at the first release and plays
    in real time, so AppendOnly releases audio as soon as it is final, and the
    caller only appends.

    realtime=False (one WAV file): nobody plays during synthesis. AppendOnly's
    playback clock would release audio early and block redraws of it, so
    hold=None keeps everything back until the end. The engine then redraws
    anywhere, and the single yielded buffer holds the final audio.
    """
    from flash.common.append import AppendOnly
    from flash.common.stream import HOP, SR

    if realtime:
        out = AppendOnly(
            start_final=lambda: HOP * engine.sample_rate // SR - engine.stats.get("cut", 0),
            sample_rate=engine.sample_rate,
        )
    else:
        out = AppendOnly(hold=None, sample_rate=engine.sample_rate)
    if not has_readable_text(text):
        raise ValueError("nothing in the text could be read: Tontaube reads English text only")
    spoken = False
    if spoken_text is None:
        chunks = engine.stream(text, boundary=out.boundary)
    else:
        chunks = engine.stream(spoken_text, verbalize=False, boundary=out.boundary)
    for start, audio in chunks:
        ready = out.put(start, audio)
        if len(ready):
            spoken = True
            yield pcm16(ready)
    tail = out.flush()
    if len(tail):
        spoken = True
        yield pcm16(tail)
    if not spoken:
        raise ValueError("nothing in the text could be read: Tontaube reads English text only")


def write_wav(output: str, pcm: bytes, rate: int, channels: int) -> None:
    Path(output).parent.mkdir(parents=True, exist_ok=True)
    with wave.open(output, "wb") as wf:
        wf.setnchannels(channels)
        wf.setsampwidth(2)
        wf.setframerate(rate)
        wf.writeframes(pcm)


def serve(engine, out, stdin, *, captions_enabled: bool = False) -> int:
    """Daemon mode, protocol v2. The model stays resident; PCM is framed on `out`.

    With captions enabled, one estimated alignment arrives after all audio. The
    PCM path stays live; word timing is a completed-utterance estimate only.
    """

    def frame(obj) -> None:
        out.write((json.dumps(obj) + "\n").encode("utf-8"))

    # Best effort: a warmup failure is not a reason to refuse to serve, and the
    # real request will surface the same error properly framed.
    try:
        for _ in stream(engine, "Ready."):
            pass
    except Exception as exc:  # pragma: no cover - environment dependent
        print(f"WARNING: warmup failed: {exc}", file=sys.stderr, flush=True)

    out.write(b"READY 2\n")
    out.flush()

    while True:
        line = stdin.readline()
        if not line:
            return 0
        line = line.strip()
        if not line:
            continue
        try:
            # The ok header must precede every other frame, so it is emitted
            # with the first audio rather than up front.
            header = False
            pcm_bytes = 0
            spoken_text = None
            request_text = json.loads(line)["text"]
            if captions_enabled:
                try:
                    spoken_text = engine.front.verbalize(request_text)
                except Exception as exc:
                    print(f"WARNING: caption verbalization failed: {exc}", file=sys.stderr, flush=True)
            for pcm in stream(engine, request_text, spoken_text=spoken_text):
                if not header:
                    frame(
                        {
                            "ok": True,
                            "sample_rate": SAMPLE_RATE,
                            "channels": 1,
                            "bits_per_sample": 16,
                        }
                    )
                    header = True
                frame({"chunk": len(pcm)})
                out.write(pcm)
                out.flush()
                pcm_bytes += len(pcm)
            if not header:
                raise RuntimeError("no audio produced")
            if captions_enabled and spoken_text is not None:
                duration_ms = pcm_bytes * 1000 / (2 * SAMPLE_RATE)
                captions = estimate_captions(request_text, spoken_text, duration_ms)
                if captions is not None:
                    frame({"captions": captions})
            frame({"end": True})
        except Exception as exc:
            frame({"ok": False, "error": str(exc)})
        out.flush()


def main() -> int:
    _force_utf8_mode()
    # Protocol JSON reaches the daemon as UTF-8; Windows text-mode stdin defaults
    # to the locale codepage, which mangles non-ASCII text.
    if hasattr(sys.stdin, "reconfigure"):
        sys.stdin.reconfigure(encoding="utf-8")

    parser = argparse.ArgumentParser(description="Tontaube Flash CLI wrapper for CopySpeech")
    parser.add_argument("--text", help="Inline text to synthesize")
    parser.add_argument("--text-file", help="Path to a UTF-8 text file to synthesize")
    parser.add_argument("--voice", default=VOICE, help=f"Voice name (only {VOICE})")
    parser.add_argument(
        "--speed", type=float, default=1.0, help="Accepted for the shared contract; ignored"
    )
    parser.add_argument("--output", help="Output WAV file path (required unless --serve)")
    parser.add_argument(
        "--captions",
        action="store_true",
        help="Write estimated captions; daemon captions arrive after audio finishes",
    )
    parser.add_argument(
        "--serve", action="store_true", help="Keep the model in RAM and read JSON requests on stdin"
    )
    parser.add_argument(
        "--device",
        default="cpu",
        choices=["cpu", "cuda"],
        help="cpu (prebuilt engine) or cuda (NVIDIA GPU, no fallback)",
    )
    parser.add_argument(
        "--threads", type=int, default=None, help="CPU engine threads (default: automatic)"
    )
    parser.add_argument(
        "--engine-dir",
        type=Path,
        default=DEFAULT_ENGINE_DIR,
        help="Engine folder holding upstream/, weights/, cache/ (default: beside scripts/)",
    )
    args = parser.parse_args()

    if args.speed <= 0:
        print("ERROR: --speed must be greater than 0", file=sys.stderr)
        return 2
    if args.serve:
        text = None
    else:
        if not args.output:
            print("ERROR: --output is required unless --serve is given", file=sys.stderr)
            return 2
        text = read_text(args)
    try:
        resolve_voice(args.voice)
    except ValueError as exc:
        print(f"ERROR: {exc}", file=sys.stderr)
        return 1

    # Claim fd 1 before anything loads, so no import can reach the protocol pipe.
    out = claim_protocol_stdout() if args.serve else None

    engine = None
    try:
        engine = load_engine(args.engine_dir, args.device, args.threads)
    except Exception as exc:
        print(f"ERROR: {exc}", file=sys.stderr)
        return 1

    if abs(args.speed - 1.0) > 1e-6:
        print("NOTE: --speed is ignored; Tontaube Flash has no speed control", file=sys.stderr)

    try:
        if args.serve:
            return serve(engine, out, sys.stdin, captions_enabled=args.captions)
        spoken_text = engine.front.verbalize(text) if args.captions else None
        pcm = b"".join(
            stream(engine, text, realtime=False, spoken_text=spoken_text)
        )
        write_wav(args.output, pcm, SAMPLE_RATE, 1)
        if spoken_text is not None:
            duration_ms = len(pcm) * 1000 / (2 * SAMPLE_RATE)
            captions = estimate_captions(text, spoken_text, duration_ms)
            if captions is not None:
                Path(args.output + ".captions.json").write_text(
                    json.dumps(captions), encoding="utf-8"
                )
        print(f"OK -> {args.output}", file=sys.stderr)
        return 0
    except Exception as exc:
        print(f"ERROR: {exc}", file=sys.stderr)
        return 1
    finally:
        close = getattr(engine, "close", None)
        if close is not None:
            with contextlib.suppress(Exception):
                close()


if __name__ == "__main__":
    sys.exit(main())
