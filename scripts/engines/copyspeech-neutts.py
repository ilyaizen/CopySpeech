#!/usr/bin/env python3
"""CLI wrapper for NeuTTS Mini 1 (Neuphonic, English, 37M parameters).

Reads text (inline or from a file), synthesizes with the bundled CPU runtime
(no PyTorch, no GPU), and writes a 24 kHz mono WAV file. Kept stable so
CopySpeech's args_template never changes when upstream shifts.

Invoked by CopySpeech via:
    uv run --project {engine_dir}/neutts python {engine_dir}/neutts/scripts/copyspeech-neutts.py \\
        --text-file {input} --voice {voice} --output {output}

With --serve the model stays in RAM and the wrapper speaks protocol v2
(see src-tauri/src/tts/local_daemon.rs): READY 2, then one JSON request per
stdin line answered with a format header, caption-frame-plus-PCM-chunk pairs,
and an end frame. Stdin EOF ends the process.

Two built-in English voices: Arthur (British male) and Nora (American female).
No voice cloning (add_voice is never called). Text is generated at most 30 s
per call, so the text is split into pieces of a few sentences (or clause-sized
runs for overlong sentences) and each piece is streamed with the model's own
sentence mode.

Captions are native: every word carries the model's own start/end time and its
character span in the written text, so nothing is estimated. Word offsets are
converted to UTF-16 code units (CopySpeech's caption unit) and times are offset
into the concatenated audio clock.

Offline: the weights live in <engine_dir>/weights (neutts-backbone-q8_0.gguf,
neutts-decoder-q8_0.gguf; fetched by the installer from the gated
neuphonic/neutts-mini-1 repo) and the model is opened from that local folder.
HF_HUB_OFFLINE=1 is set so nothing reaches the network at synthesis time.

Telemetry: NEUTTS_TELEMETRY=0 is set before the library loads and the model is
opened with telemetry=False, so the upstream usage report is off.

Licensing: weights and code are under the NeuTTS Open License 1.1 (LICENSE and
licenses/ ship beside the weights). Free research use and limited commercial
use; large-revenue commercial deployments need a paid license.
"""

import argparse
import contextlib
import json
import os
import re
import sys
import unicodedata
import warnings
from pathlib import Path

from copyspeech_wrapper_common import (
    pcm16,
    read_text,
    split_sentences,
    write_wav,
)

SAMPLE_RATE = 24000
DEFAULT_VOICE = "Arthur"
# Public voice label -> the speaker id inside the package.
SPEAKERS = {"arthur": "arthur", "nora": "nora"}
BUILTIN_VOICES = ("Arthur", "Nora")
DEFAULT_WEIGHTS = Path(__file__).resolve().parents[1] / "weights"
MODEL_FILES = ("neutts-backbone-q8_0.gguf", "neutts-decoder-q8_0.gguf")
# One generation call must stay under the model's 30 s limit. 60 words is
# about 22 s at typical English pace; 300 characters keeps a one-word-per-space
# run under the same cap before the model's own sentence mode splits it further.
PIECE_MAX_CHARS = 300
PIECE_MAX_WORDS = 60


def _force_utf8_mode() -> None:
    """Re-exec with -X utf8 on Windows when UTF-8 mode is off.

    Protocol JSON arrives on stdin, and the package reads its voice tables and
    licences with bare read_text(). Both default to the locale codepage
    (cp1252) on Windows. Check the env first so the re-exec happens once.
    """
    if os.name != "nt" or sys.flags.utf8_mode or os.environ.get("PYTHONUTF8") == "1":
        return
    import subprocess

    os.environ["PYTHONUTF8"] = "1"
    result = subprocess.run(
        [sys.executable, "-X", "utf8", str(Path(__file__).resolve()), *sys.argv[1:]],
    )
    sys.exit(result.returncode)


def resolve_voice(name: str) -> str:
    """Map a catalog voice name to the package's speaker id."""
    key = name.strip().lower()
    if key not in SPEAKERS:
        raise ValueError(
            f"unknown voice {name!r}: NeuTTS Mini 1 has two English voices, "
            f"{BUILTIN_VOICES[0]} and {BUILTIN_VOICES[1]}"
        )
    return SPEAKERS[key]


def has_readable_text(text: str) -> bool:
    """True when the text holds a Latin letter or a digit.

    The model speaks nine languages through its phonemizer, but this engine is
    English-only (language="en"). Text in another script would either be read
    as gibberish or leave punctuation only and produce noise, so it is refused
    up front.
    """
    return any(
        char.isdigit() or (char.isalpha() and unicodedata.name(char, "").startswith("LATIN"))
        for char in text
    )


def claim_protocol_stdout():
    """Return a binary stream on the ORIGINAL stdout; send everything else to stderr.

    The package prints its seed and load lines to stdout; native code can write
    to fd 1 too. Duplicating fd 1 for the protocol and pointing fd 1 at stderr
    covers both without desyncing the framing.
    """
    sys.stdout.flush()
    protocol_fd = os.dup(1)
    os.dup2(2, 1)
    sys.stdout = sys.stderr
    return os.fdopen(protocol_fd, "wb")


def load_engine(weights_dir: Path):
    """Return a ready NeuTTSMini opened from the local weights folder.

    Every model file is checked first so a missing download is a clear error
    instead of a Hugging Face lookup. Telemetry and the Hub are both switched
    off before the package loads. Nothing may print to stdout before the
    handshake; the package's own prints go to stderr.
    """
    os.environ["NEUTTS_TELEMETRY"] = "0"
    os.environ["HF_HUB_OFFLINE"] = "1"
    missing = [name for name in MODEL_FILES if not (weights_dir / name).is_file()]
    if missing:
        raise RuntimeError(
            f"model files missing in {weights_dir}: {', '.join(missing)}; "
            "re-run install-extra-engines.sh --engine neutts (install-extra-engines.ps1 -Engine neutts)"
        )
    with contextlib.redirect_stdout(sys.stderr):
        from neutts import NeuTTSMini

        tts = NeuTTSMini(
            backbone_repo=str(weights_dir),
            language="en",
            watermark=False,
            telemetry=False,
        )
    return tts


def _utf16_offsets(text: str) -> list[int]:
    """UTF-16 code-unit offset of every string index in text (length + 1)."""
    offsets = [0] * (len(text) + 1)
    units = 0
    for index, char in enumerate(text):
        units += 2 if ord(char) > 0xFFFF else 1
        offsets[index + 1] = units
    return offsets


def _split_long(piece: str, start: int) -> list[tuple[int, int]]:
    """Split one overlong sentence on word boundaries."""
    spans: list[tuple[int, int]] = []
    cur_start = None
    cur_end = 0
    words = 0
    for match in re.finditer(r"\S+\s*", piece):
        if cur_start is None:
            cur_start = match.start()
        elif match.end() - cur_start > PIECE_MAX_CHARS or words >= PIECE_MAX_WORDS:
            spans.append((start + cur_start, start + cur_end))
            cur_start = match.start()
            words = 0
        cur_end = match.end()
        words += 1
    if cur_start is not None and cur_end > cur_start:
        spans.append((start + cur_start, start + cur_end))
    return spans


def split_pieces(text: str) -> list[tuple[int, int]]:
    """Return (start, end) spans of the text that each fit one call.

    Sentences stay whole when they fit; longer ones are split on spaces. Whitespace
    between spans is left out (word offsets are still into the full text).
    """
    spans: list[tuple[int, int]] = []
    cursor = 0
    for piece in split_sentences(text):
        piece_start = cursor
        cursor += len(piece)
        if not piece.strip():
            continue
        if len(piece) <= PIECE_MAX_CHARS and len(piece.split()) <= PIECE_MAX_WORDS:
            stripped_start = piece_start + (len(piece) - len(piece.lstrip()))
            spans.append((stripped_start, piece_start + len(piece.rstrip())))
        else:
            spans.extend(_split_long(piece.rstrip(), piece_start))
    return spans


def stream(tts, speaker: str, text: str):
    """Yield (pcm, rate, channels, captions) per audio chunk; captions cumulative.

    Each piece runs through the model's own sentence stream with native word
    timings. Word times arrive on each piece's own clock, so they are shifted
    by the duration of the audio already emitted; word offsets are shifted into
    the full text and converted to UTF-16 units.
    """
    if not has_readable_text(text):
        raise ValueError(
            "nothing in the text could be read: NeuTTS Mini 1 reads English text only"
        )
    offsets = _utf16_offsets(text)
    words: list[dict] = []
    samples = 0
    produced = False
    for start, end in split_pieces(text):
        piece = text[start:end]
        if not piece.strip():
            continue
        base_ms = samples * 1000 / SAMPLE_RATE
        with warnings.catch_warnings():
            warnings.simplefilter("error", UserWarning)
            try:
                chunks = tts.infer_stream_with_words(
                    piece,
                    speaker=speaker,
                    language="en",
                    as_written=True,
                    sentences=True,
                )
                for chunk, new_words in chunks:
                    for word in new_words:
                        text_start = offsets[start + word.char_start]
                        text_end = offsets[start + word.char_end]
                        if text_end <= text_start:
                            continue
                        start_ms = round(word.start * 1000 + base_ms, 1)
                        end_ms = round(max(word.end, word.start) * 1000 + base_ms, 1)
                        words.append(
                            {
                                "text_start": text_start,
                                "text_end": text_end,
                                "start_ms": start_ms,
                                "end_ms": max(end_ms, start_ms),
                            }
                        )
                    if len(chunk):
                        pcm = pcm16(chunk)
                        samples += len(chunk)
                        produced = True
                        yield pcm, SAMPLE_RATE, 1, {"text": text, "words": list(words)}
            except UserWarning as warning:
                raise ValueError(str(warning)) from None
    if not produced:
        raise ValueError(
            "nothing in the text could be read: NeuTTS Mini 1 reads English text only"
        )


def serve(tts, speaker: str, out) -> int:
    """Daemon mode, protocol v2. Model stays resident; PCM is framed on stdout.

    `out` is the binary stream on the original stdout (claim_protocol_stdout);
    everything else writes to stderr so nothing can reorder the framing.
    """
    def frame(obj) -> None:
        out.write((json.dumps(obj) + "\n").encode("utf-8"))

    # Best effort: a warmup failure is not a reason to refuse to serve, and the
    # real request will surface the same error properly framed.
    try:
        for _ in stream(tts, speaker, "Ready."):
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
            # with the first audio rather than up front.
            header = False
            for pcm, rate, channels, captions in stream(tts, speaker, json.loads(line)["text"]):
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

    parser = argparse.ArgumentParser(description="NeuTTS Mini 1 CLI wrapper for CopySpeech")
    parser.add_argument("--text", help="Inline text to synthesize")
    parser.add_argument("--text-file", help="Path to a UTF-8 text file to synthesize")
    parser.add_argument(
        "--voice",
        default=DEFAULT_VOICE,
        help="Voice name: Arthur (British male) or Nora (American female)",
    )
    parser.add_argument(
        "--speed",
        type=float,
        default=1.0,
        help="Accepted for the shared contract; ignored (playback time-stretch applies speed)",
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
        speaker = resolve_voice(args.voice)
    except ValueError as exc:
        print(f"ERROR: {exc}", file=sys.stderr)
        return 1

    # Claim fd 1 before anything loads, so no import or native print can reach
    # the protocol pipe.
    out = claim_protocol_stdout() if args.serve else None
    if not args.serve:
        sys.stdout = sys.stderr

    try:
        tts = load_engine(args.weights_dir)
    except Exception as exc:  # pragma: no cover - environment dependent
        print(f"ERROR: {exc}", file=sys.stderr)
        return 1

    if abs(args.speed - 1.0) > 1e-6:
        print(
            "NOTE: --speed is ignored; NeuTTS Mini 1 has no speed control "
            "(playback time-stretch applies speed)",
            file=sys.stderr,
        )

    try:
        if args.serve:
            return serve(tts, speaker, out)
        parts: list[bytes] = []
        captions: dict | None = None
        for pcm, rate, channels, captions in stream(tts, speaker, text):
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
    finally:
        with contextlib.suppress(Exception):
            tts.close()


if __name__ == "__main__":
    sys.exit(main())
