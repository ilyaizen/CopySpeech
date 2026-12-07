#!/usr/bin/env python3
"""CLI wrapper for kale-tts-1-nano (KaleComputer, English, 7.5M parameters).

Reads text (inline or from a file), synthesizes with the int8 ONNX model, and
writes a 24kHz mono WAV file. Kept stable so CopySpeech's args_template never
changes when upstream shifts.

Invoked by CopySpeech via:
    uv run --project {engine_dir}/kale python {engine_dir}/kale/scripts/copyspeech-kale.py \
        --text-file {input} --voice {voice} --output {output} [--speed 1.0]

With --serve the model stays in RAM and the wrapper speaks protocol v2
(see src-tauri/src/tts/local_daemon.rs): READY 2, then one JSON request per
stdin line answered with a format header, caption-frame-plus-PCM-chunk pairs,
and an end frame. Stdin EOF ends the process.

The model reads one sentence per call (up to 510 phoneme tokens), so the text
is synthesized sentence by sentence: each sentence becomes one PCM chunk, so
first audio flows without waiting for the whole request. Each chunk is
preceded by a cumulative caption frame. Word times are estimated
proportionally from each sentence's real audio duration; the graph exposes the
waveform only, no alignment.

Text goes through the release G2P front end (kale_tts.py + kale_frontend.js,
vendored beside this wrapper by the installer) running in-process via QuickJS.
US and British accents both load when the front-end data is present. A
sentence with nothing to pronounce is skipped. If no sentence can be read, the
request fails with an error saying so; the wrapper never returns silent audio.

Weights live in <engine_dir>/weights and the G2P data in <engine_dir>/frontend
(both fetched by install-engine.ps1 / install-engine.sh from
KaleComputer/kale-tts-1-nano, Apache-2.0). The voices were designed from
one-line text descriptions; none is a real person. Their training audio is
Maya-1 model output and must never be presented as a recording of a human
being (Maya-1 use policy).
"""

import argparse
import contextlib
import json
import os
import sys
from pathlib import Path

from copyspeech_wrapper_common import (
    offset_timings,
    pcm16,
    read_text,
    split_sentences,
    utf16_len,
    word_timings,
    write_wav,
)

SAMPLE_RATE = 24000
DEFAULT_VOICE = "Magnus"
DEFAULT_WEIGHTS = Path(__file__).resolve().parents[1] / "weights"


def _force_utf8_mode() -> None:
    """Re-exec with -X utf8 on Windows when UTF-8 mode is off.

    kale_tts reads the G2P front-end data (heavily non-ASCII) with bare
    read_text() calls, and this wrapper reads protocol JSON from stdin. Both
    default to the locale codepage (cp1252) on Windows, which dies with
    "'charmap' codec can't decode byte 0x90..." on real text. UTF-8 mode
    fixes files and stdio together. Check env first so the re-exec happens
    once: uv and the dev shells set PYTHONUTF8=1 already.
    """
    if os.name != "nt" or sys.flags.utf8_mode or os.environ.get("PYTHONUTF8") == "1":
        return
    import subprocess

    os.environ["PYTHONUTF8"] = "1"
    result = subprocess.run(
        [sys.executable, "-X", "utf8", str(Path(__file__).resolve()), *sys.argv[1:]],
    )
    sys.exit(result.returncode)


def load_engine(weights_dir: Path):
    """Return the KaleTTS runtime (session, G2P front end, voice tables).

    kale_tts.py and kale_frontend.js sit beside this wrapper; the G2P word
    data lives in <engine_dir>/frontend, which kale_tts finds relative to
    itself. The QuickJS front end needs no Node. Model load and any library
    output must never precede the daemon handshake on stdout.
    """
    model_path = weights_dir / "kale-tts-1-nano.onnx"
    if not model_path.is_file():
        raise RuntimeError(f"model not found: {model_path}; re-run install-engine.ps1 -Engine kale")
    frontend_dir = Path(__file__).resolve().parents[1] / "frontend"
    if not (frontend_dir / "words" / "g2p.bin").is_file():
        raise RuntimeError(f"front-end data not found: {frontend_dir}; re-run install-engine.ps1 -Engine kale")

    sys.path.insert(0, str(Path(__file__).resolve().parent))
    with contextlib.redirect_stdout(sys.stderr):
        import numpy as np  # noqa: F401 - kept beside the session import
        from kale_tts import KaleTTS

        tts = KaleTTS(str(weights_dir), providers=["CPUExecutionProvider"], graph="int8")
    return tts


def synthesize(tts, voice, speed: float, sentence: str):
    """Run the front end and graph on one sentence; return float32 samples.

    The front end may split a piece further; every sub-sentence's audio is
    concatenated, so one caption unit covers the whole sentence piece.
    """
    import numpy as np

    meta, style, feeds = tts.voice(voice)
    accent = meta.get("accent", "en-us")
    parts = []
    for sub in tts.frontend(sentence, accent):
        ids = tts._ids(sub["ipa"], accent)[:510]
        if not ids:
            continue
        x = np.array([[0, *ids, 0]], dtype=np.int64)
        batch = {
            "input_ids": x,
            "style": style[min(len(ids), len(style)) - 1][None],
            "speed": np.full(1, speed, dtype=np.float32),
            **feeds,
        }
        parts.append(tts.session.run(None, batch)[0][0])
    if not parts:
        return None
    return np.concatenate(parts) if len(parts) > 1 else parts[0]


def stream(tts, voice, speed: float, text: str):
    """Yield (pcm, rate, channels, captions) per sentence; captions cumulative.

    The caption frame before a chunk covers every sentence so far. Word offsets
    are exact in the joined text; word times are estimated from each sentence's
    real audio duration.
    """
    sentences = split_sentences(text)
    if not any(sentence.strip() for sentence in sentences):
        raise ValueError("no text to synthesize")
    joined = ""
    words: list[dict] = []
    offset_ms = 0.0
    spoken = 0
    for sentence in sentences:
        if not sentence.strip():
            joined += sentence
            continue
        audio = synthesize(tts, voice, speed, sentence)
        if audio is None or audio.size == 0:
            joined += sentence
            continue
        pcm = pcm16(audio)
        duration_ms = len(pcm) / 2 * 1000 / SAMPLE_RATE
        words.extend(
            offset_timings(word_timings(sentence, duration_ms), utf16_len(joined), offset_ms)
        )
        joined += sentence
        offset_ms += duration_ms
        spoken += 1
        yield pcm, SAMPLE_RATE, 1, {"text": joined, "words": list(words)}
    if spoken == 0:
        raise ValueError(
            "nothing in the text could be read: kale reads English text only"
        )


def serve(tts, voice, speed: float) -> int:
    """Daemon mode, protocol v2. Model stays resident; PCM is framed on stdout.

    Everything goes through sys.stdout.buffer - mixing text and binary writes to
    the same fd would let their separate buffers reorder the framing.
    """
    out = sys.stdout.buffer

    def frame(obj) -> None:
        out.write((json.dumps(obj) + "\n").encode("utf-8"))

    # Best effort: a warmup failure is not a reason to refuse to serve, and the
    # real request will surface the same error properly framed.
    try:
        for _ in stream(tts, voice, speed, "Ready."):
            pass
    except Exception as exc:  # pragma: no cover - environment dependent
        print(f"WARNING: warmup failed: {exc}", file=sys.stderr, flush=True)

    out.write(b"READY 2\n")
    out.flush()

    while True:
        line = sys.stdin.readline()
        if not line:
            return 0
        line = line.strip()
        if not line:
            continue
        try:
            # The ok header must precede every other frame, so it is emitted
            # from the first sentence rather than up front.
            header = False
            for pcm, rate, channels, captions in stream(tts, voice, speed, json.loads(line)["text"]):
                if not header:
                    frame(
                        {
                            "ok": True,
                            "sample_rate": rate,
                            "channels": channels,
                            "bits_per_sample": 16,
                        }
                    )
                    header = True
                frame({"captions": captions})
                if pcm:
                    frame({"chunk": len(pcm)})
                    out.write(pcm)
            if not header:
                raise RuntimeError("no audio produced")
            frame({"end": True})
        except Exception as exc:  # pragma: no cover - environment dependent
            frame({"ok": False, "error": str(exc)})
        out.flush()


def main() -> int:
    _force_utf8_mode()
    # Protocol JSON reaches the daemon as UTF-8; Windows text-mode stdin
    # defaults to the locale codepage, which mangles non-ASCII text.
    if hasattr(sys.stdin, "reconfigure"):
        sys.stdin.reconfigure(encoding="utf-8")

    parser = argparse.ArgumentParser(description="kale-tts-1-nano CLI wrapper for CopySpeech")
    parser.add_argument("--text", help="Inline text to synthesize")
    parser.add_argument("--text-file", help="Path to a UTF-8 text file to synthesize")
    parser.add_argument(
        "--voice",
        default=DEFAULT_VOICE,
        help="Voice name from the catalog, e.g. Kenzie (US) or Amy (British)",
    )
    parser.add_argument(
        "--speed",
        type=float,
        default=1.0,
        help="Speaking rate passed to the model (1 = as predicted)",
    )
    parser.add_argument("--output", help="Output WAV file path (required unless --serve)")
    parser.add_argument(
        "--serve", action="store_true", help="Keep the model in RAM and read JSON requests on stdin"
    )
    parser.add_argument(
        "--weights-dir",
        type=Path,
        default=DEFAULT_WEIGHTS,
        help="Weights folder (default: weights/ beside this engine dir)",
    )
    args = parser.parse_args()

    if args.serve:
        text = None
    else:
        if not args.output:
            print("ERROR: --output is required unless --serve is given", file=sys.stderr)
            return 2
        text = read_text(args)

    try:
        tts = load_engine(args.weights_dir)
    except Exception as exc:  # pragma: no cover - environment dependent
        print(f"ERROR: {exc}", file=sys.stderr)
        return 1

    try:
        voice = tts.resolve_voice(args.voice)
    except ValueError as exc:
        print(f"ERROR: {exc}", file=sys.stderr)
        return 1

    # The daemon log is where a user checks which execution provider runs.
    print(f"providers: {tts.session.get_providers()}", file=sys.stderr, flush=True)

    if args.serve:
        return serve(tts, voice, args.speed)

    try:
        parts: list[bytes] = []
        captions: dict | None = None
        for pcm, rate, channels, captions in stream(tts, voice, args.speed, text):
            if pcm:
                parts.append(pcm)
        write_wav(args.output, b"".join(parts), SAMPLE_RATE, 1)
        if captions and captions["words"]:
            Path(args.output + ".captions.json").write_text(json.dumps(captions), encoding="utf-8")
        print(f"OK -> {args.output}", file=sys.stderr)
        return 0
    except Exception as exc:  # pragma: no cover - environment dependent
        print(f"ERROR: {exc}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    sys.exit(main())
