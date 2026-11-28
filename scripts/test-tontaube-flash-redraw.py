"""Run with python scripts/test-tontaube-flash-redraw.py (needs numpy); no model, GPU, or network.

Proves the Tontaube Flash wrapper keeps engine redraws in one-shot WAV output.
The engine redraws audio only when upstream's AppendOnly reports that audio as
not yet released. AppendOnly's default playback clock releases audio as it
becomes final, which suits a player but not a file. The batch path must hold
everything until the end (hold=None) so every redraw lands, and the daemon
path must keep streaming.

The tests run the REAL pinned upstream AppendOnly against a fake engine that
follows the real engine's boundary rule. They look for upstream in
$TONTAUBE_UPSTREAM, the installed engine folder, then tontaube_clone_new/repo,
and check the file against the installer pin.
"""

import hashlib
import importlib.util
import io
import json
import os
import sys
import tempfile
import unittest
import wave
from pathlib import Path
from unittest.mock import patch

import numpy as np

SCRIPTS = Path(__file__).resolve().parent
HERE = SCRIPTS / "tontaube-flash"
HOP = 3200
SR = 24000
OLD, NEW = 0.1, 0.9  # sample values: audio before and after the redraw
FRAMES = 9
REDRAW_AT = 2  # frame where the redraw starts; the daemon's hold (4 frames) has passed it by REDRAW_AFTER
REDRAW_AFTER = 7  # the engine redraws once it has produced this many frames


def load(name, path):
    spec = importlib.util.spec_from_file_location(name, path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def find_upstream(pins):
    """Return an upstream folder whose append.py matches the installer pin, or None."""
    candidates = []
    if os.environ.get("TONTAUBE_UPSTREAM"):
        candidates.append(Path(os.environ["TONTAUBE_UPSTREAM"]))
    local = os.environ.get("LOCALAPPDATA")
    if local:
        candidates.append(Path(local) / "CopySpeech" / "engines" / "tontaube-flash" / "upstream")
    candidates.append(SCRIPTS.parent / "tontaube_clone_new" / "repo")
    sha256, _ = pins["flash/common/append.py"]
    for root in candidates:
        path = root / "flash" / "common" / "append.py"
        if path.is_file():
            # git on Windows may check the file out with CRLF; the pin is LF.
            data = path.read_bytes().replace(b"\r\n", b"\n")
            if hashlib.sha256(data).hexdigest() == sha256:
                return root
    return None


assets = load("tontaube_assets_redraw_test", HERE / "tontaube_assets.py")
wrapper = load("copyspeech_tontaube_redraw", HERE / "copyspeech-tontaube-flash.py")
UPSTREAM = find_upstream(assets.UPSTREAM_FILES)


def frame(value, count=1):
    return np.full(HOP * count, value, np.float32)


class FakeEngine:
    """Follows the real engine's contract for `boundary`.

    It produces FRAMES frames of OLD audio. After REDRAW_AFTER frames it wants
    to redraw from frame REDRAW_AT on, with NEW audio. It does so only when the
    boundary is still at or before that frame. Past the boundary the audio is
    kept as released. The real engine behaves the same way.
    """

    sample_rate = SR
    stats = {}

    def __init__(self):
        self.redrawn = None  # None until the engine decided

    def stream(self, text, boundary=None):
        for index in range(FRAMES):
            yield (index * HOP, frame(OLD))
            if index + 1 == REDRAW_AFTER:
                self.redrawn = boundary() <= REDRAW_AT * HOP
                if self.redrawn:
                    redo = REDRAW_AFTER - REDRAW_AT
                    yield (REDRAW_AT * HOP, frame(NEW, redo))


def decode(pcm: bytes) -> np.ndarray:
    return np.frombuffer(pcm, dtype="<i2").astype(np.float32) / 32767.0


def frames_of(samples: np.ndarray):
    """The value of each whole frame (every sample in a frame must agree)."""
    out = []
    for index in range(len(samples) // HOP):
        piece = samples[index * HOP : (index + 1) * HOP]
        assert np.allclose(piece, piece[0], atol=1e-3), f"frame {index} is mixed"
        out.append(round(float(piece[0]), 1))
    return out


@unittest.skipIf(UPSTREAM is None, "pinned upstream AppendOnly not found (set TONTAUBE_UPSTREAM)")
class RedrawTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        sys.path.insert(0, str(UPSTREAM))
        try:
            import flash.common.append as upstream_append
            import flash.common.stream as upstream_stream
        finally:
            sys.path.remove(str(UPSTREAM))
        cls.append_module = upstream_append
        cls.modules = {
            "flash": sys.modules["flash"],
            "flash.common": sys.modules["flash.common"],
            "flash.common.append": upstream_append,
            "flash.common.stream": upstream_stream,
        }
        cls.created = ("flash", "flash.common", "flash.common.append", "flash.common.stream")

    @classmethod
    def tearDownClass(cls):
        for name in cls.created:
            sys.modules.pop(name, None)

    def setUp(self):
        # A slow, jittery wall clock would make the daemon path flaky. Time
        # stands still, and the engine is known to be fast (frame_s).
        real = self.append_module.AppendOnly
        self.constructed = []
        constructed = self.constructed

        class FastClock(real):
            def __init__(self, **kwargs):
                kwargs.setdefault("frame_s", 0.001)
                kwargs.setdefault("clock", lambda: 0.0)
                constructed.append(dict(kwargs))
                super().__init__(**kwargs)

        patcher = patch.dict(sys.modules, self.modules)
        patcher.start()
        self.addCleanup(patcher.stop)
        patcher = patch.object(self.append_module, "AppendOnly", FastClock)
        patcher.start()
        self.addCleanup(patcher.stop)

    def run_stream(self, **kwargs):
        engine = FakeEngine()
        chunks = list(wrapper.stream(engine, "Hello there. How are you?", **kwargs))
        return engine, chunks

    def test_batch_keeps_the_redraw(self):
        engine, chunks = self.run_stream(realtime=False)
        self.assertTrue(engine.redrawn, "engine was told audio was already released")
        self.assertEqual(len(chunks), 1, "batch must release everything at the end")
        expected = [OLD] * REDRAW_AT + [NEW] * (REDRAW_AFTER - REDRAW_AT) + [OLD] * (
            FRAMES - REDRAW_AFTER
        )
        self.assertEqual(frames_of(decode(chunks[0])), expected)

    def test_batch_builds_append_only_without_hold(self):
        self.run_stream(realtime=False)
        self.assertEqual(len(self.constructed), 1)
        self.assertIsNone(self.constructed[0]["hold"])
        self.assertEqual(self.constructed[0]["sample_rate"], SR)

    def test_default_playback_clock_loses_the_redraw(self):
        """Control: the old behaviour in a file. Proves the test can fail."""
        engine, chunks = self.run_stream()  # realtime default, like the daemon
        self.assertFalse(engine.redrawn, "fixture no longer exercises the lost redraw")
        samples = decode(b"".join(chunks))
        self.assertEqual(frames_of(samples), [OLD] * FRAMES)

    def test_stream_default_is_realtime_and_releases_early(self):
        _, chunks = self.run_stream()
        self.assertGreater(len(chunks), 1, "daemon path must release audio before the end")
        self.assertNotIn("hold", self.constructed[0])

    def test_first_chunk_precedes_the_engine_finishing(self):
        produced = []

        class Probe(FakeEngine):
            def stream(self, text, boundary=None):
                for piece in super().stream(text, boundary):
                    produced.append(piece[0])
                    yield piece

        stream = wrapper.stream(Probe(), "Hello there.")
        next(stream)
        self.assertLess(len(produced), FRAMES + 1, "first chunk waited for the whole engine")
        stream.close()

    def test_main_writes_a_wav_with_the_redraw(self):
        engine = FakeEngine()
        with tempfile.TemporaryDirectory() as tmp:
            out = Path(tmp) / "nested" / "out.wav"
            argv = ["prog", "--text", "Hello there.", "--output", str(out)]
            with (
                patch.object(wrapper, "load_engine", return_value=engine),
                patch.object(wrapper, "_force_utf8_mode"),
                patch.object(sys, "argv", argv),
            ):
                self.assertEqual(wrapper.main(), 0)
            with wave.open(str(out), "rb") as wf:
                self.assertEqual((wf.getnchannels(), wf.getsampwidth(), wf.getframerate()), (1, 2, SR))
                samples = decode(wf.readframes(wf.getnframes()))
        self.assertTrue(engine.redrawn)
        self.assertEqual(
            frames_of(samples),
            [OLD] * REDRAW_AT + [NEW] * (REDRAW_AFTER - REDRAW_AT) + [OLD] * (FRAMES - REDRAW_AFTER),
        )

    def test_unreadable_text_still_raises_in_batch(self):
        with self.assertRaises(ValueError):
            list(wrapper.stream(FakeEngine(), "!!! ???", realtime=False))

    def test_serve_uses_the_streaming_path(self):
        out = io.BytesIO()
        stdin = io.StringIO(json.dumps({"text": "Hello there."}) + "\n")
        calls = []
        real_stream = wrapper.stream

        def spy(engine, text, **kwargs):
            calls.append(kwargs)
            return real_stream(engine, text, **kwargs)

        with patch.object(wrapper, "stream", spy):
            self.assertEqual(wrapper.serve(FakeEngine(), out, stdin), 0)
        self.assertEqual(len(calls), 2)  # warmup, then the request
        for kwargs in calls:
            self.assertTrue(kwargs.get("realtime", True))
        wire = out.getvalue()
        self.assertGreater(wire.count(b'{"chunk"'), 1)
        self.assertTrue(wire.rstrip().endswith(b'{"end": true}'))


if __name__ == "__main__":
    unittest.main()
