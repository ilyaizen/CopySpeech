"""Shared local-engine wrapper helpers.

Install this module beside each wrapper. Keep its names and signatures compatible
with wrappers already installed by earlier releases.
"""

import contextlib
import glob
import os
import re
import sys
import wave
from pathlib import Path

_SENTENCE_END = re.compile(r"[.!?。！？]+[\"'”’)]*\s*")
_WORD = re.compile(r"\S+")


def enable_cuda_dlls() -> None:
    """Make NVIDIA wheel libraries available to ONNX Runtime.

    Windows extension modules need add_dll_directory, while LoadLibrary needs
    PATH. Non-Windows ONNX Runtime preloads its wheels and can print to stdout.
    Redirect that output so it cannot corrupt the daemon protocol.
    """
    try:
        import nvidia
    except ImportError:
        print(
            "WARNING: --device cuda but no nvidia-* runtime wheels in this project; "
            "re-run the installer with -Cuda",
            file=sys.stderr,
            flush=True,
        )
        return
    if os.name != "nt":
        import onnxruntime

        with contextlib.redirect_stdout(sys.stderr):
            onnxruntime.preload_dlls()
        return
    root = list(nvidia.__path__)[0]
    dirs = []
    for pattern in ("*/bin", "*/bin/*"):
        for path in glob.glob(os.path.join(root, pattern)):
            if os.path.isdir(path):
                os.add_dll_directory(path)
                dirs.append(path)
    if dirs:
        os.environ["PATH"] = ";".join(dirs) + ";" + os.environ["PATH"]


def read_text(args) -> str:
    if args.text_file:
        return Path(args.text_file).read_text(encoding="utf-8")
    if args.text:
        return args.text
    print("ERROR: provide --text or --text-file", file=sys.stderr)
    sys.exit(2)


def utf16_len(s: str) -> int:
    """Count UTF-16 code units, the offset unit used by CopySpeech captions."""
    return len(s.encode("utf-16-le")) // 2


def split_sentences(text: str) -> list[str]:
    """Split on terminal punctuation while preserving the original text."""
    parts, start = [], 0
    for match in _SENTENCE_END.finditer(text):
        parts.append(text[start : match.end()])
        start = match.end()
    tail = text[start:]
    if tail:
        if parts and not tail.strip():
            parts[-1] += tail
        else:
            parts.append(tail)
    return parts


def word_timings(text: str, duration_ms: float) -> list[dict]:
    """Estimate timings with exact UTF-16 offsets and unrounded milliseconds."""
    matches = list(_WORD.finditer(text))
    if not matches:
        return []
    weights = [match.end() - match.start() for match in matches]
    total = sum(weights)
    timings = []
    cursor = 0.0
    units = 0
    walked = 0
    for index, (match, width) in enumerate(zip(matches, weights)):
        units += utf16_len(text[walked : match.start()])
        walked = match.start()
        cursor_end = (
            duration_ms if index == len(matches) - 1 else cursor + duration_ms * width / total
        )
        timings.append(
            {
                "text_start": units,
                "text_end": units + utf16_len(match.group()),
                "start_ms": cursor,
                "end_ms": cursor_end,
            }
        )
        units += utf16_len(match.group())
        walked = match.end()
        cursor = cursor_end
    return timings


def offset_timings(timings: list[dict], text_offset: int, ms_offset: float) -> list[dict]:
    """Shift sentence timings and round once after accumulating offsets."""
    return [
        {
            "text_start": timing["text_start"] + text_offset,
            "text_end": timing["text_end"] + text_offset,
            "start_ms": round(timing["start_ms"] + ms_offset, 1),
            "end_ms": round(timing["end_ms"] + ms_offset, 1),
        }
        for timing in timings
    ]


def pcm16(samples) -> bytes:
    """Convert float samples to clipped signed 16-bit little-endian PCM."""
    import numpy as np

    clipped = np.clip(np.asarray(samples, dtype=np.float32), -1.0, 1.0)
    return (clipped * 32767.0).astype("<i2").tobytes()


def write_wav(output: str, pcm: bytes, rate: int, channels: int) -> None:
    Path(output).parent.mkdir(parents=True, exist_ok=True)
    with wave.open(output, "wb") as wf:
        wf.setnchannels(channels)
        wf.setsampwidth(2)
        wf.setframerate(rate)
        wf.writeframes(pcm)
