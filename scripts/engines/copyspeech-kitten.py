#!/usr/bin/env python3
"""CLI wrapper for KittenTTS - used by CopySpeech.

Reads text (inline or from a file), synthesizes with KittenTTS, and writes a
24kHz WAV file. Kept stable so CopySpeech's args_template never changes when
upstream shifts.

Invoked by CopySpeech via:
    uv run --project {engine_dir}/kitten python {engine_dir}/kitten/scripts/copyspeech-kitten.py \
        --text-file {input} --voice {voice} --output {output} [--speed 1.0] [--device cuda]

With --serve the model is loaded once and stays in RAM, speaking protocol v2
(see src-tauri/src/tts/local_daemon.rs): READY 2, then one JSON request per
stdin line answered with a format header, caption-frame-plus-PCM-chunk pairs,
and an end frame. Stdin EOF ends the process.

KittenTTS has no incremental API, so the text is synthesized one sentence at a
time: each sentence becomes one PCM chunk, so first audio flows without
waiting for the whole request. Each chunk is preceded by a cumulative caption
frame, the shape ElevenLabs streams: its text covers every sentence so far
with exact UTF-16 word offsets, while word times are estimated proportionally
from each sentence's real audio duration. CopySpeech keeps only the newest
snapshot on every consumer, so the final frame doubles as the whole-request
alignment.
"""

import argparse
import contextlib
import json
import sys
from pathlib import Path

from copyspeech_wrapper_common import (
    enable_cuda_dlls,
    offset_timings,
    pcm16,
    read_text,
    split_sentences,
    utf16_len,
    word_timings,
    write_wav,
)

SAMPLE_RATE = 24000


def load_engine(model_name: str, device: str):
    """Build a KittenTTS and return it with the ONNX session it ended up using.

    The pinned 0.8.1 wheel takes no provider or device argument — its
    `KittenTTS(model_name, cache_dir)` builds the session itself — so the GPU is
    selected by swapping the session afterwards. Both `model` and `session` are
    public attributes of the object, and CPU never touches this path.
    """
    from kittentts import KittenTTS

    # Model load (and any progress output HF prints for a first download) must
    # never precede the daemon handshake on stdout.
    with contextlib.redirect_stdout(sys.stderr):
        tts = KittenTTS(model_name)
        inner = getattr(tts, "model", None)
        session = getattr(inner, "session", None)

        if device == "cuda":
            if session is None or not hasattr(inner, "model_path"):
                raise RuntimeError(
                    "this KittenTTS build exposes no ONNX session to move to the GPU"
                )
            import onnxruntime as ort

            inner.session = ort.InferenceSession(
                inner.model_path,
                providers=[
                    ("CUDAExecutionProvider", {"cudnn_conv_algo_search": "HEURISTIC"}),
                    "CPUExecutionProvider",
                ],
            )
            session = inner.session

    return tts, session


def stream(tts, voice: str, speed: float, text: str):
    """Yield (pcm, rate, channels, captions) per sentence; captions cumulative.

    The caption frame before a chunk covers every sentence so far — word
    offsets exact in the joined text, word times estimated from each sentence's
    real audio duration — because CopySpeech's live player and its batch
    collector both keep only the newest snapshot. Anything the wheel prints
    during generate is destaged to stderr: on stdout it would interleave with
    the protocol's binary frames.
    """
    sentences = split_sentences(text)
    if not any(sentence.strip() for sentence in sentences):
        raise ValueError("no sentences to synthesize")
    joined = ""
    words: list[dict] = []
    offset_ms = 0.0
    for sentence in sentences:
        with contextlib.redirect_stdout(sys.stderr):
            samples = tts.generate(
                text=sentence.strip(), voice=voice, speed=speed, clean_text=True
            )
        pcm = pcm16(samples)
        if not pcm:
            raise ValueError(f"KittenTTS produced no audio for {sentence.strip()!r}")
        duration_ms = len(pcm) / 2 * 1000 / SAMPLE_RATE
        words.extend(
            offset_timings(word_timings(sentence, duration_ms), utf16_len(joined), offset_ms)
        )
        joined += sentence
        offset_ms += duration_ms
        yield pcm, SAMPLE_RATE, 1, {"text": joined, "words": list(words)}


def serve(tts, voice: str, speed: float) -> int:
    """Daemon mode, protocol v2. Model stays resident; PCM is framed on stdout.

    Everything goes through sys.stdout.buffer — mixing text and binary writes to
    the same fd would let their separate buffers reorder the framing.

    Synthesis is warmed before the handshake: the first call after a model load
    pays one-off costs (phonemizer init, ONNX graph warmup) that later calls do
    not, and folding that into startup keeps the first real utterance as fast as
    every one after it. CopySpeech prewarms in the background, so this is free.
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
            # from the first sentence rather than up front: a request whose
            # first sentence fails has produced nothing to describe.
            header = False
            for pcm, rate, channels, captions in stream(
                tts, voice, speed, json.loads(line)["text"]
            ):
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
    parser = argparse.ArgumentParser(description="KittenTTS CLI wrapper for CopySpeech")
    parser.add_argument("--text", help="Inline text to synthesize")
    parser.add_argument("--text-file", help="Path to a UTF-8 text file to synthesize")
    parser.add_argument(
        "--voice",
        default="Rosie",
        help="Voice name. Options: Bella, Jasper, Luna, Bruno, Rosie, Hugo, Kiki, Leo",
    )
    parser.add_argument(
        "--speed",
        type=float,
        default=1.0,
        help="Native synthesis speed multiplier rendered by the model (1 = normal)",
    )
    parser.add_argument(
        "--model",
        default="KittenML/kitten-tts-nano-0.8",
        help="HuggingFace model id (default: kitten-tts-nano-0.8, 25MB)",
    )
    parser.add_argument("--output", help="Output WAV file path (required unless --serve)")
    parser.add_argument("--serve", action="store_true", help="Keep the model in RAM and read JSON requests on stdin")
    parser.add_argument("--device", default="cpu", choices=["cpu", "cuda"], help="Inference device")
    args = parser.parse_args()

    if args.serve:
        text = None
    else:
        if not args.output:
            print("ERROR: --output is required unless --serve is given", file=sys.stderr)
            return 2
        text = read_text(args)

    if args.device == "cuda":
        enable_cuda_dlls()

    try:
        import kittentts  # noqa: F401  (imported for its side effect: the check)
    except ImportError as exc:  # pragma: no cover - environment dependent
        print(f"ERROR: missing dependency: {exc}", file=sys.stderr)
        print("Reinstall with: ./scripts/install-extra-engines.ps1 -Engine kitten -Force", file=sys.stderr)
        return 1

    try:
        tts, session = load_engine(args.model, args.device)
    except Exception as exc:  # pragma: no cover - environment dependent
        print(f"ERROR: {exc}", file=sys.stderr)
        return 1

    # The daemon log is where a user checks whether the GPU is actually in use.
    providers = session.get_providers() if session is not None else "unknown"
    print(f"providers: {providers}", file=sys.stderr, flush=True)

    if args.serve:
        return serve(tts, args.voice, args.speed)

    try:
        parts: list[bytes] = []
        captions: dict | None = None
        for pcm, rate, channels, captions in stream(tts, args.voice, args.speed, text):
            if pcm:
                parts.append(pcm)
        write_wav(args.output, b"".join(parts), SAMPLE_RATE, 1)
        if captions and captions["words"]:
            Path(args.output + ".captions.json").write_text(
                json.dumps(captions), encoding="utf-8"
            )
        print(f"OK -> {args.output}", file=sys.stderr)
        return 0
    except Exception as exc:  # pragma: no cover - environment dependent
        print(f"ERROR: {exc}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    sys.exit(main())
