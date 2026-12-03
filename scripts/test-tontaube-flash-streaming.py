"""Run with python scripts/test-tontaube-flash-streaming.py (needs numpy); no model, GPU, or network.

Proves the Tontaube Flash daemon streams: the first PCM chunk must reach the
reader while synthesis is still running. A gated engine blocks the second chunk
until the test has seen the first one on a real OS pipe. Without a flush after
each chunk the bytes stay in the buffered writer and the test times out.
"""

import importlib.util
import io
import json
import os
import queue
import sys
import threading
import types
import unittest
from pathlib import Path
from unittest.mock import patch

import numpy as np

HERE = Path(__file__).parent / "tontaube-flash"
WAIT = 5.0  # seconds to wait for bytes that must already be visible
CHUNK_SAMPLES = 4800
CHUNK_BYTES = CHUNK_SAMPLES * 2


def load_wrapper():
    spec = importlib.util.spec_from_file_location(
        "copyspeech_tontaube_streaming", HERE / "copyspeech-tontaube-flash.py"
    )
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


wrapper = load_wrapper()


class PassThroughAppend:
    """Releases each piece at once, the way AppendOnly does for final audio."""

    def __init__(self, **_):
        self.released = 0

    def boundary(self):
        return self.released

    def put(self, start, audio):
        self.released = start + len(audio)
        return audio

    def flush(self):
        return np.zeros(0, np.float32)


class GatedEngine:
    """Yields one piece, then blocks until `gate` is set, then yields another."""

    sample_rate = 24000
    stats = {}

    def __init__(self, gate, gated_text):
        self.gate, self.gated_text = gate, gated_text
        self.gate_reached = threading.Event()

    def stream(self, text, boundary=None):
        piece = (0, np.full(CHUNK_SAMPLES, 0.25, np.float32))
        yield piece
        if text == self.gated_text:
            self.gate_reached.set()
            if not self.gate.wait(WAIT * 2):
                raise RuntimeError("gate never opened")
        yield (CHUNK_SAMPLES, np.full(CHUNK_SAMPLES, 0.5, np.float32))


def fake_modules():
    return {
        "flash": types.ModuleType("flash"),
        "flash.common": types.ModuleType("flash.common"),
        "flash.common.append": types.SimpleNamespace(AppendOnly=PassThroughAppend),
        "flash.common.stream": types.SimpleNamespace(HOP=3200, SR=24000),
    }


def parse_complete(wire):
    """Parse `wire` as whole frames. Raise ValueError on a partial frame."""
    frames, pos = [], 0
    while pos < len(wire):
        end = wire.find(b"\n", pos)
        if end < 0:
            raise ValueError("partial frame line")
        text = wire[pos:end].decode()
        pos = end + 1
        if text.startswith("READY"):
            frames.append(text)
            continue
        frame = json.loads(text)
        if "chunk" in frame:
            if pos + frame["chunk"] > len(wire):
                raise ValueError("partial PCM payload")
            pos += frame["chunk"]
        frames.append(frame)
    return frames


class LivePipeTests(unittest.TestCase):
    """serve() writes to a real, fully buffered OS pipe; a reader thread watches it."""

    def setUp(self):
        read_fd, write_fd = os.pipe()
        self.out = io.BufferedWriter(io.FileIO(write_fd, "wb"), buffer_size=1 << 20)
        self.received = queue.Queue()
        self.reader = threading.Thread(target=self._read, args=(read_fd,), daemon=True)
        self.reader.start()
        self.gate = threading.Event()
        self.addCleanup(self.gate.set)  # never leave serve() blocked

    def _read(self, read_fd):
        with os.fdopen(read_fd, "rb", buffering=0) as stream:
            while True:
                data = stream.read(65536)
                self.received.put(data)
                if not data:
                    return

    def read_until(self, wire, needed):
        """Append pipe bytes to `wire` until it holds `needed` bytes. Fail on timeout."""
        while len(wire) < needed:
            try:
                data = self.received.get(timeout=WAIT)
            except queue.Empty:
                self.fail(
                    f"only {len(wire)} of {needed} bytes visible after {WAIT}s while synthesis "
                    "was still running: serve() did not flush the first chunk"
                )
            if not data:
                self.fail("pipe closed early")
            wire += data
        return wire

    def test_first_chunk_is_visible_before_synthesis_ends(self):
        engine = GatedEngine(self.gate, gated_text="Hello there.")
        stdin = io.StringIO(json.dumps({"text": "Hello there."}) + "\n")
        result = []

        def run():
            with patch.dict(sys.modules, fake_modules()):
                result.append(wrapper.serve(engine, self.out, stdin))
            self.out.close()  # EOF for the reader

        server = threading.Thread(target=run, daemon=True)
        server.start()

        wire = self.read_until(b"", len(b"READY 2\n"))
        self.assertTrue(wire.startswith(b"READY 2\n"))
        self.assertTrue(engine.gate_reached.wait(WAIT), "engine never reached the gate")

        # The engine is parked at the gate. Header, chunk frame, and PCM must be visible now.
        header = json.dumps(
            {"ok": True, "sample_rate": 24000, "channels": 1, "bits_per_sample": 16}
        ).encode() + b"\n"
        chunk_frame = json.dumps({"chunk": CHUNK_BYTES}).encode() + b"\n"
        first_audio = len(b"READY 2\n") + len(header) + len(chunk_frame) + CHUNK_BYTES
        wire = self.read_until(wire, first_audio)
        self.assertFalse(self.gate.is_set(), "gate opened before the first chunk was seen")
        frames = parse_complete(wire[:first_audio])
        self.assertEqual(frames[0], "READY 2")
        self.assertTrue(frames[1]["ok"])
        self.assertEqual(frames[2], {"chunk": CHUNK_BYTES})

        # Release the engine; the rest must arrive and the stream must end cleanly.
        self.gate.set()
        server.join(WAIT)
        self.assertFalse(server.is_alive(), "serve() did not finish")
        self.assertEqual(result, [0])
        while True:
            data = self.received.get(timeout=WAIT)
            if not data:
                break
            wire += data
        frames = parse_complete(wire)
        self.assertEqual([f for f in frames if isinstance(f, dict) and "chunk" in f][1:], [{"chunk": CHUNK_BYTES}])
        self.assertEqual(frames[-1], {"end": True})


class RecordingStream:
    """Binary sink that records the bytes written at each flush."""

    def __init__(self):
        self.buffer = bytearray()
        self.flushed = []

    def write(self, data):
        self.buffer += data
        return len(data)

    def flush(self):
        self.flushed.append(bytes(self.buffer))


class FlushBoundaryTests(unittest.TestCase):
    def serve(self, texts):
        engine = GatedEngine(threading.Event(), gated_text=None)
        out = RecordingStream()
        stdin = io.StringIO("".join(json.dumps({"text": t}) + "\n" for t in texts))
        with patch.dict(sys.modules, fake_modules()):
            code = wrapper.serve(engine, out, stdin)
        self.assertEqual(code, 0)
        return out

    def test_every_flush_lands_on_a_frame_boundary(self):
        out = self.serve(["Hello there."])
        for snapshot in out.flushed:
            parse_complete(snapshot)  # raises on a half-written frame

    def test_one_flush_per_chunk_not_only_at_request_end(self):
        out = self.serve(["Hello there."])
        counts = [
            sum(1 for f in parse_complete(s) if isinstance(f, dict) and "chunk" in f)
            for s in out.flushed
        ]
        # READY flush, then one flush after each of the 2 chunks, then the end frame flush.
        self.assertEqual(counts[:4], [0, 1, 2, 2])

    def test_header_is_never_flushed_without_its_audio(self):
        out = self.serve(["Hello there."])
        for snapshot in out.flushed:
            frames = parse_complete(snapshot)
            if any(isinstance(f, dict) and f.get("ok") for f in frames):
                self.assertTrue(any(isinstance(f, dict) and "chunk" in f for f in frames))


if __name__ == "__main__":
    unittest.main()
