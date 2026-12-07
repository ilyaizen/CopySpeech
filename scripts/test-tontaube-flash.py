"""Run with python scripts/test-tontaube-flash.py (needs numpy); no model, GPU, or network.

Covers the Tontaube Flash wrapper and its pinned-download module. A real-engine
check (CPU and CUDA audio) lives in the installers' smoke tests. The AppendOnly
test runs only when the pinned upstream sources are installed: set
TONTAUBE_UPSTREAM_DIR to an engine's upstream/ folder.
"""

import hashlib
import importlib.util
import io
import json
import os
import subprocess
import sys
import tempfile
import threading
import types
import unittest
import wave
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from unittest.mock import patch

import numpy as np

HERE = Path(__file__).parent / "engines"
COMMON = Path(__file__).parent / "lib"
sys.path.insert(0, str(COMMON))


def load(name, filename):
    spec = importlib.util.spec_from_file_location(name, HERE / filename)
    module = importlib.util.module_from_spec(spec)
    sys.modules[name] = module
    spec.loader.exec_module(module)
    return module


assets = load("tontaube_assets", "tontaube_assets.py")
wrapper = load("copyspeech_tontaube", "copyspeech-tontaube-flash.py")


class AssetPinTests(unittest.TestCase):
    def test_every_pin_is_a_sha256_with_a_size(self):
        pins = [
            *assets.UPSTREAM_FILES.values(),
            *assets.UPSTREAM_GPU_FILES.values(),
            *assets.NOTICE_FILES.values(),
            *assets.WEIGHT_FILES_CPU.values(),
            *assets.WEIGHT_FILES_GPU.values(),
        ]
        for kinds in assets.LIBRARIES.values():
            pins += [(sha, size) for _, sha, size in kinds.values()]
        for sha, size in pins:
            self.assertRegex(sha, r"^[0-9a-f]{64}$")
            self.assertGreater(size, 0)

    def test_sources_are_fixed_not_moving(self):
        self.assertRegex(assets.COMMIT, r"^[0-9a-f]{40}$")
        self.assertRegex(assets.WEIGHTS_REVISION, r"^[0-9a-f]{40}$")
        self.assertIn(assets.COMMIT, assets.RAW_URL)
        self.assertIn(assets.WEIGHTS_REVISION, assets.WEIGHTS_URL)
        self.assertIn(assets.TAG, assets.RELEASE_URL)

    def test_library_names_match_their_platform(self):
        for (tag, arch), kinds in assets.LIBRARIES.items():
            self.assertEqual(set(kinds), {"cpu", "text"})
            for kind, (name, _, _) in kinds.items():
                self.assertTrue(name.startswith(f"libflash_{kind}-{tag}-{arch}-"), name)

    def test_gpu_weights_are_int4_only(self):
        names = sorted(assets.WEIGHT_FILES_GPU)
        self.assertEqual(
            names,
            [
                "gpu/detector.safetensors",
                "gpu/lm_int4.safetensors",
                "gpu/misc_mix.safetensors",
                "gpu/vv_int8.safetensors",
            ],
        )

    def test_supported_platforms_resolve(self):
        self.assertEqual(assets.host_key("Windows", "AMD64"), ("windows", "x86_64"))
        self.assertEqual(assets.host_key("Linux", "x86_64"), ("linux", "x86_64"))
        self.assertEqual(assets.host_key("Darwin", "arm64"), ("macos", "aarch64"))
        self.assertEqual(assets.host_key("Linux", "aarch64"), ("linux", "aarch64"))
        self.assertEqual(assets.host_key("Linux", "arm64"), ("linux", "aarch64"))

    def test_linux_arm64_pins_match_the_upstream_v1_2_0_release(self):
        cpu = assets.LIBRARIES[("linux", "aarch64")]["cpu"]
        text = assets.LIBRARIES[("linux", "aarch64")]["text"]
        self.assertEqual(
            cpu,
            (
                "libflash_cpu-linux-aarch64-12d93542ac0209e2.so",
                "ec1f7ebf9b23a4edcde131da767650551fc61fec7a7f550776b8386fdbb172fa",
                5744368,
            ),
        )
        self.assertEqual(
            text,
            (
                "libflash_text-linux-aarch64-635cf8a3eb44b702.so",
                "d58dccfb470e8edc176d29ff508402ce4ef84e703b652a7a996d3ca2601d262a",
                5046336,
            ),
        )
        for kind in ("cpu", "text"):
            url = f"{assets.RELEASE_URL}/{assets.LIBRARIES[('linux', 'aarch64')][kind][0]}"
            self.assertTrue(url.startswith("https://github.com/craitech/tontaube/releases/download/v1.2.0/"))

    def test_linux_arm64_library_path_and_cpu_download_plan(self):
        key = ("linux", "aarch64")
        path = assets.library_path(Path("engine"), "cpu", key)
        self.assertEqual(path, Path("engine/cache/flash/libflash_cpu-linux-aarch64-12d93542ac0209e2.so"))
        fetched = []
        with (
            patch.object(assets, "host_key", return_value=key),
            patch.object(assets, "ensure", lambda url, dest, sha, size, log=print: fetched.append(dest.name)),
        ):
            assets.ensure_all(Path("engine"), gpu=False, log=lambda _: None)
        self.assertIn("libflash_cpu-linux-aarch64-12d93542ac0209e2.so", fetched)
        self.assertNotIn("libflash_text-linux-aarch64-635cf8a3eb44b702.so", fetched)  # GPU only

    def test_unsupported_platforms_fail_loudly(self):
        for system, machine in [
            ("Windows", "ARM64"),
            ("Darwin", "x86_64"),
            ("Linux", "armv7l"),
            ("FreeBSD", "amd64"),
        ]:
            with self.assertRaisesRegex(assets.UnsupportedPlatform, "no pinned build"):
                assets.host_key(system, machine)

    def test_cuda_is_refused_where_it_cannot_run(self):
        assets.check_gpu_platform(("windows", "x86_64"))
        assets.check_gpu_platform(("linux", "x86_64"))
        for key in [("macos", "aarch64"), ("linux", "aarch64")]:
            with self.assertRaisesRegex(assets.UnsupportedPlatform, "CUDA"):
                assets.check_gpu_platform(key)


class DownloadTests(unittest.TestCase):
    def setUp(self):
        self.tmp = Path(tempfile.mkdtemp())
        self.addCleanup(lambda: __import__("shutil").rmtree(self.tmp, ignore_errors=True))
        self.src = self.tmp / "src.bin"
        self.src.write_bytes(b"pinned bytes")
        self.sha = hashlib.sha256(b"pinned bytes").hexdigest()

    def test_download_verifies_and_places_file(self):
        dest = self.tmp / "out" / "file.bin"
        assets.download(self.src.as_uri(), dest, self.sha, 12)
        self.assertEqual(dest.read_bytes(), b"pinned bytes")
        self.assertFalse(dest.with_name("file.bin.part").exists())

    def test_sha_mismatch_deletes_the_download_and_raises(self):
        dest = self.tmp / "file.bin"
        with self.assertRaisesRegex(assets.AssetError, "sha256 mismatch"):
            assets.download(self.src.as_uri(), dest, "0" * 64, 12)
        self.assertFalse(dest.exists())
        self.assertFalse(dest.with_name("file.bin.part").exists())

    def test_a_missing_file_is_a_hard_error_not_a_retry_loop(self):
        with self.assertRaises(assets.AssetError):
            assets.download((self.tmp / "nope").as_uri(), self.tmp / "x", self.sha, 12)

    def test_ensure_keeps_a_verified_file_without_fetching(self):
        dest = self.tmp / "keep.bin"
        dest.write_bytes(b"pinned bytes")
        before = dest.stat().st_mtime_ns
        logs = []
        assets.ensure("file:///does/not/exist", dest, self.sha, 12, logs.append)
        self.assertEqual(dest.stat().st_mtime_ns, before)
        self.assertIn("verified", logs[0])

    def test_ensure_replaces_a_wrong_file(self):
        dest = self.tmp / "stale.bin"
        dest.write_bytes(b"old bytes!!!")
        assets.ensure(self.src.as_uri(), dest, self.sha, 12, lambda _: None)
        self.assertEqual(dest.read_bytes(), b"pinned bytes")


PAYLOAD = bytes(range(256)) * 40  # 10240 bytes
PAYLOAD_SHA = hashlib.sha256(PAYLOAD).hexdigest()


class FlakyServer:
    """Local HTTP server. `plan` lists one behavior per request; the last one repeats.

    ok        honor Range (206 + Content-Range) or send 200
    truncate  promise the full length, send half of what is owed, then close
    ignore    answer 200 with the whole file even when a Range is sent
    416       answer 416 to every request
    corrupt   200 with same-size wrong bytes
    long      200 with extra bytes appended
    badrange  206 that starts at the wrong offset
    """

    def __init__(self, plan, payload=PAYLOAD):
        self.plan, self.payload, self.ranges = list(plan), payload, []
        outer = self

        class Handler(BaseHTTPRequestHandler):
            protocol_version = "HTTP/1.1"

            def log_message(self, *_):
                pass

            def do_GET(self):
                n = len(outer.ranges)
                mode = outer.plan[min(n, len(outer.plan) - 1)]
                header = self.headers.get("Range")
                outer.ranges.append(header)
                data, start = outer.payload, 0
                if header:
                    start = int(header.removeprefix("bytes=").rstrip("-"))
                if mode == "416":
                    self.send_response(416)
                    self.send_header("Content-Range", f"bytes */{len(data)}")
                    self.send_header("Content-Length", "0")
                    self.end_headers()
                    return
                if mode == "corrupt":
                    data, start = bytes(b ^ 0xFF for b in data), 0
                elif mode == "long":
                    data, start = data + b"extra", 0
                elif mode == "ignore":
                    start = 0
                if start and mode in ("ok", "truncate"):
                    self.send_response(206)
                    self.send_header("Content-Range", f"bytes {start}-{len(data) - 1}/{len(data)}")
                elif start and mode == "badrange":
                    self.send_response(206)
                    self.send_header("Content-Range", f"bytes 0-{len(data) - 1}/{len(data)}")
                else:
                    start = 0
                    self.send_response(200)
                body = data[start:]
                self.send_header("Content-Length", str(len(body)))
                self.send_header("Connection", "close")
                self.end_headers()
                self.wfile.write(body[: len(body) // 2] if mode == "truncate" else body)
                self.close_connection = True

        self.httpd = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        self.url = f"http://127.0.0.1:{self.httpd.server_address[1]}/file.bin"
        threading.Thread(target=self.httpd.serve_forever, daemon=True).start()

    def close(self):
        self.httpd.shutdown()
        self.httpd.server_close()


class HttpDownloadTests(unittest.TestCase):
    def setUp(self):
        self.tmp = Path(tempfile.mkdtemp())
        self.addCleanup(lambda: __import__("shutil").rmtree(self.tmp, ignore_errors=True))
        self.dest = self.tmp / "file.bin"
        self.part = self.tmp / "file.bin.part"

    def serve(self, plan, payload=PAYLOAD):
        server = FlakyServer(plan, payload)
        self.addCleanup(server.close)
        return server

    def fetch(self, server, sha=PAYLOAD_SHA, size=len(PAYLOAD)):
        assets.download(server.url, self.dest, sha, size, lambda _: None)

    def test_interrupted_response_resumes_with_a_range_request(self):
        server = self.serve(["truncate", "ok"])
        self.fetch(server)
        self.assertEqual(self.dest.read_bytes(), PAYLOAD)
        self.assertFalse(self.part.exists())
        self.assertEqual(server.ranges, [None, f"bytes={len(PAYLOAD) // 2}-"])

    def test_repeated_interruptions_still_finish_within_the_retry_budget(self):
        server = self.serve(["truncate", "truncate", "truncate", "ok"])
        self.fetch(server)
        self.assertEqual(self.dest.read_bytes(), PAYLOAD)
        self.assertEqual(len(server.ranges), 4)

    def test_endless_interruptions_fail_loud_after_bounded_retries_and_keep_the_partial(self):
        server = self.serve(["truncate"])
        with self.assertRaisesRegex(assets.AssetError, "after 4 tries"):
            self.fetch(server)
        self.assertEqual(len(server.ranges), assets.RETRIES)
        self.assertFalse(self.dest.exists())
        self.assertTrue(0 < self.part.stat().st_size < len(PAYLOAD))
        self.assertEqual(self.part.read_bytes(), PAYLOAD[: self.part.stat().st_size])

    def test_existing_partial_is_resumed_and_verified(self):
        self.part.write_bytes(PAYLOAD[:3000])
        server = self.serve(["ok"])
        self.fetch(server)
        self.assertEqual(self.dest.read_bytes(), PAYLOAD)
        self.assertEqual(server.ranges, ["bytes=3000-"])

    def test_complete_partial_is_verified_without_a_request(self):
        self.part.write_bytes(PAYLOAD)
        server = self.serve(["416"])
        self.fetch(server)
        self.assertEqual(self.dest.read_bytes(), PAYLOAD)
        self.assertEqual(server.ranges, [])

    def test_server_that_ignores_range_restarts_from_byte_zero(self):
        self.part.write_bytes(PAYLOAD[:3000])
        server = self.serve(["ignore"])
        self.fetch(server)
        self.assertEqual(self.dest.read_bytes(), PAYLOAD)
        self.assertEqual(server.ranges, ["bytes=3000-"])

    def test_416_on_a_stale_partial_restarts_from_byte_zero(self):
        self.part.write_bytes(b"stale" * 100)
        server = self.serve(["416", "ok"])
        self.fetch(server)
        self.assertEqual(self.dest.read_bytes(), PAYLOAD)
        self.assertEqual(server.ranges, ["bytes=500-", None])

    def test_416_without_a_partial_is_a_hard_error(self):
        server = self.serve(["416"])
        with self.assertRaisesRegex(assets.AssetError, "HTTP 416"):
            self.fetch(server)
        self.assertEqual(len(server.ranges), 1)
        self.assertFalse(self.dest.exists())

    def test_partial_larger_than_the_pin_is_discarded_before_any_range(self):
        self.part.write_bytes(PAYLOAD + b"more")
        server = self.serve(["ok"])
        self.fetch(server)
        self.assertEqual(self.dest.read_bytes(), PAYLOAD)
        self.assertEqual(server.ranges, [None])

    def test_corrupt_download_fails_loud_and_leaves_nothing(self):
        server = self.serve(["corrupt"])
        with self.assertRaisesRegex(assets.AssetError, "sha256 mismatch"):
            self.fetch(server)
        self.assertEqual(len(server.ranges), 1)  # a fresh download is not retried
        self.assertFalse(self.dest.exists())
        self.assertFalse(self.part.exists())

    def test_corrupt_partial_is_replaced_by_one_clean_restart(self):
        self.part.write_bytes(b"\xff" * 3000)
        server = self.serve(["ok"])
        self.fetch(server)
        self.assertEqual(self.dest.read_bytes(), PAYLOAD)
        self.assertEqual(server.ranges, ["bytes=3000-", None])

    def test_corruption_after_the_restart_fails_loud(self):
        self.part.write_bytes(b"\xff" * 3000)
        server = self.serve(["ok", "corrupt"])
        with self.assertRaisesRegex(assets.AssetError, "sha256 mismatch"):
            self.fetch(server)
        self.assertEqual(len(server.ranges), 2)
        self.assertFalse(self.dest.exists())
        self.assertFalse(self.part.exists())

    def test_extra_bytes_fail_loud_and_remove_the_partial(self):
        server = self.serve(["long"])
        with self.assertRaises(assets.AssetError):
            self.fetch(server)
        self.assertEqual(len(server.ranges), 1)
        self.assertFalse(self.part.exists())

    def test_content_range_at_the_wrong_offset_fails_loud(self):
        self.part.write_bytes(PAYLOAD[:3000])
        server = self.serve(["badrange"])
        with self.assertRaisesRegex(assets.AssetError, "Content-Range"):
            self.fetch(server)
        self.assertFalse(self.dest.exists())
        self.assertFalse(self.part.exists())

    def test_wrong_pinned_size_fails_loud_instead_of_looping(self):
        server = self.serve(["ok"])
        with self.assertRaises(assets.AssetError):
            self.fetch(server, size=len(PAYLOAD) - 1)
        self.assertEqual(len(server.ranges), 1)
        self.assertFalse(self.dest.exists())


class VerifyTests(unittest.TestCase):
    def setUp(self):
        self.engine = Path(tempfile.mkdtemp())
        self.addCleanup(lambda: __import__("shutil").rmtree(self.engine, ignore_errors=True))

    def test_missing_library_is_an_error(self):
        with patch.object(assets, "host_key", return_value=("windows", "x86_64")):
            with self.assertRaisesRegex(assets.AssetError, "missing"):
                assets.verify_library(self.engine, "cpu")

    def test_altered_library_is_an_error(self):
        key = ("windows", "x86_64")
        with patch.object(assets, "host_key", return_value=key):
            path = assets.library_path(self.engine, "cpu", key)
            path.parent.mkdir(parents=True)
            path.write_bytes(b"not the library")
            with self.assertRaisesRegex(assets.AssetError, "does not match"):
                assets.verify_library(self.engine, "cpu")

    def test_missing_upstream_file_is_an_error(self):
        with self.assertRaisesRegex(assets.AssetError, "missing or altered"):
            assets.verify_upstream(self.engine)

    def test_weights_check_size_before_use(self):
        with self.assertRaisesRegex(assets.AssetError, "missing or wrong size"):
            assets.verify_weights(self.engine, gpu=False)
        config = self.engine / "weights" / "config.json"
        config.parent.mkdir(parents=True)
        config.write_bytes(b"x")
        with self.assertRaisesRegex(assets.AssetError, "missing or wrong size"):
            assets.verify_weights(self.engine, gpu=False)


class TextTests(unittest.TestCase):
    def test_voice_is_marcus_only(self):
        self.assertEqual(wrapper.resolve_voice("marcus"), "Marcus")
        self.assertEqual(wrapper.resolve_voice(" Marcus "), "Marcus")
        with self.assertRaisesRegex(ValueError, "one voice"):
            wrapper.resolve_voice("Kenzie")

    def test_readable_text_needs_a_latin_letter_or_digit(self):
        self.assertTrue(wrapper.has_readable_text("Hello."))
        self.assertTrue(wrapper.has_readable_text("$5"))
        self.assertTrue(wrapper.has_readable_text("café"))
        self.assertTrue(wrapper.has_readable_text("שלום 5"))
        for text in ["", "   ", "...", "שלום עולם, זה טקסט.", "你好。", "😀"]:
            self.assertFalse(wrapper.has_readable_text(text), text)

    def test_pcm16_is_signed_little_endian_and_clips(self):
        pcm = wrapper.pcm16(np.array([0.0, 0.5, -0.5, 2.0, -2.0], dtype=np.float32))
        self.assertEqual(
            np.frombuffer(pcm, "<i2").tolist(), [0, 16383, -16383, 32767, -32767]
        )

    def test_wav_roundtrip(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = str(Path(tmp) / "a" / "b.wav")
            wrapper.write_wav(path, b"\x01\x00" * 100, 24000, 1)
            with wave.open(path) as wav:
                self.assertEqual(
                    (wav.getframerate(), wav.getnchannels(), wav.getsampwidth(), wav.getnframes()),
                    (24000, 1, 2, 100),
                )


class StdoutClaimTests(unittest.TestCase):
    def test_noise_on_fd1_never_reaches_the_protocol_stream(self):
        code = (
            "import os, sys\n"
            f"sys.path.insert(0, {str(HERE)!r})\n"
            f"sys.path.insert(0, {str(COMMON)!r})\n"
            "import importlib.util\n"
            f"spec = importlib.util.spec_from_file_location('w', {str(HERE / 'copyspeech-tontaube-flash.py')!r})\n"
            "m = importlib.util.module_from_spec(spec); spec.loader.exec_module(m)\n"
            "out = m.claim_protocol_stdout()\n"
            "print('python noise')\n"
            "os.write(1, b'native noise\\n')\n"
            "out.write(b'PROTOCOL'); out.flush()\n"
        )
        result = subprocess.run(
            [sys.executable, "-c", code], capture_output=True, timeout=60
        )
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(result.stdout, b"PROTOCOL")
        self.assertIn(b"python noise", result.stderr)
        self.assertIn(b"native noise", result.stderr)


class FakeAppend:
    """Releases each piece at once, the way AppendOnly does for audio already final."""

    def __init__(self, **_):
        self.released = 0

    def boundary(self):
        return self.released

    def put(self, start, audio):
        self.released = start + len(audio)
        return audio

    def flush(self):
        return np.zeros(0, np.float32)


class FakeEngine:
    sample_rate = 24000
    stats = {}

    def __init__(self, pieces=None, error=None):
        self.pieces, self.error, self.texts = pieces, error, []

    def stream(self, text, boundary=None):
        self.texts.append(text)
        if self.error:
            raise self.error
        yield from self.pieces if self.pieces is not None else [(0, np.full(4800, 0.25, np.float32))]


def run_serve(engine, requests, append=FakeAppend):
    modules = {
        "flash": types.ModuleType("flash"),
        "flash.common": types.ModuleType("flash.common"),
        "flash.common.append": types.SimpleNamespace(AppendOnly=append),
        "flash.common.stream": types.SimpleNamespace(HOP=3200, SR=24000),
    }
    out = io.BytesIO()
    stdin = io.StringIO("".join(json.dumps({"text": text}) + "\n" for text in requests))
    with patch.dict(sys.modules, modules):
        code = wrapper.serve(engine, out, stdin)
    return code, out.getvalue()


def parse(wire):
    """Split a protocol stream into frames; PCM bytes are checked against their length."""
    frames, pos = [], 0
    while pos < len(wire):
        end = wire.index(b"\n", pos)
        text = wire[pos:end].decode()
        pos = end + 1
        if text.startswith("READY"):
            frames.append(text)
            continue
        frame = json.loads(text)
        if "chunk" in frame:
            frame["bytes"] = wire[pos : pos + frame["chunk"]]
            assert len(frame["bytes"]) == frame["chunk"]
            pos += frame["chunk"]
        frames.append(frame)
    return frames


class ServeTests(unittest.TestCase):
    def test_protocol_v2_frames_in_order_with_warmup_before_ready(self):
        engine = FakeEngine()
        code, wire = run_serve(engine, ["Hello there."])
        self.assertEqual(code, 0)
        frames = parse(wire)
        self.assertEqual(frames[0], "READY 2")
        self.assertEqual(engine.texts, ["Ready.", "Hello there."])  # warmup came first
        self.assertEqual(
            frames[1], {"ok": True, "sample_rate": 24000, "channels": 1, "bits_per_sample": 16}
        )
        self.assertEqual(frames[2]["chunk"], 9600)  # 4800 samples x 2 bytes
        self.assertEqual(frames[3], {"end": True})
        self.assertEqual(len(frames), 4)  # no caption frames

    def test_unreadable_text_gets_an_error_frame_and_the_daemon_lives(self):
        _, wire = run_serve(FakeEngine(), ["שלום", "Still here."])
        frames = parse(wire)
        self.assertEqual(frames[0], "READY 2")
        self.assertFalse(frames[1]["ok"])
        self.assertIn("English text only", frames[1]["error"])
        self.assertTrue(frames[2]["ok"])
        self.assertEqual(frames[-1], {"end": True})

    def test_engine_failure_is_an_error_frame_not_a_crash(self):
        engine = FakeEngine(error=RuntimeError("boom"))
        code, wire = run_serve(engine, ["Hello."])
        self.assertEqual(code, 0)
        frames = parse(wire)
        self.assertEqual(frames[0], "READY 2")  # warmup failure does not block serving
        self.assertEqual(frames[1], {"ok": False, "error": "boom"})

    def test_silent_engine_yields_error_not_silent_audio(self):
        _, wire = run_serve(FakeEngine(pieces=[]), ["Hello."])
        self.assertEqual(parse(wire)[1], {"ok": False, "error": "nothing in the text could be read: Tontaube reads English text only"})


@unittest.skipUnless(os.environ.get("TONTAUBE_UPSTREAM_DIR"), "needs the installed upstream package")
class RealAppendOnlyTests(unittest.TestCase):
    """A redraw replaces unplayed audio; the wrapper's output must equal the final audio."""

    def test_replacement_before_release_never_leaks_the_old_audio(self):
        sys.path.insert(0, os.environ["TONTAUBE_UPSTREAM_DIR"])
        self.addCleanup(lambda: sys.path.remove(os.environ["TONTAUBE_UPSTREAM_DIR"]))
        from flash.common.append import AppendOnly

        frame = 3200
        good = [np.full(frame, 0.05 * (i + 1), np.float32) for i in range(12)]
        bad = np.full(frame, 0.95, np.float32)
        pieces = [(i * frame, bad if i == 7 else good[i]) for i in range(8)]
        pieces.append((7 * frame, good[7]))  # the redraw: replaces frame 7
        pieces += [((i) * frame, good[i]) for i in range(8, 12)]

        class Engine(FakeEngine):
            def stream(self, text, boundary=None):
                yield from pieces

        engine = Engine()
        engine.stats = {"cut": 0}
        with patch.object(wrapper, "has_readable_text", return_value=True):
            pcm = b"".join(wrapper.stream(engine, "x"))
        samples = np.frombuffer(pcm, "<i2").astype(np.float32) / 32767
        expected = np.concatenate(good)
        self.assertEqual(len(samples), len(expected))
        self.assertTrue(np.allclose(samples, expected, atol=2 / 32767))
        self.assertFalse(np.any(np.isclose(samples, 0.95, atol=0.01)))


class CaptionPrototypeTests(unittest.TestCase):
    def test_mapping_expansion_and_utf16_offsets(self):
        text = "😀 Dr. Ada paid $5.09 today."
        spoken = "Doctor Ada paid five dollars and nine cents today."
        alignment = wrapper.estimate_captions(text, spoken, 1000)
        encoded = text.encode("utf-16-le")
        spans = [encoded[w["text_start"] * 2:w["text_end"] * 2].decode("utf-16-le")
                 for w in alignment["words"]]
        self.assertEqual(spans, ["Dr", "Ada", "paid", "5.09", "today"])
        self.assertEqual(alignment["words"][0]["text_start"], 3)
        self.assertEqual(alignment["words"][-1]["end_ms"], 1000)
        for previous, current in zip(alignment["words"], alignment["words"][1:]):
            self.assertEqual(previous["end_ms"], current["start_ms"])

    def test_rejects_unmappable_insertions_and_invalid_duration(self):
        self.assertIsNone(wrapper.estimate_captions("hello world", "hello extra world", 100))
        for duration in [0, -1, float("inf"), float("nan")]:
            self.assertIsNone(wrapper.estimate_captions("hello", "hello", duration))
        self.assertIsNone(wrapper.estimate_captions("...", "hello", 100))

    def test_repeated_words_stay_in_one_ambiguous_phrase(self):
        units = wrapper.spoken_caption_units("go go home", "go go home")
        self.assertEqual(units, [(0, 5, 4), (6, 10, 4)])

    def test_one_shot_sidecar_is_opt_in(self):
        engine = types.SimpleNamespace(front=types.SimpleNamespace(verbalize=lambda text: text))
        with tempfile.TemporaryDirectory() as tmp:
            output = str(Path(tmp) / "audio.wav")
            for enabled in (False, True):
                argv = ["wrapper", "--text", "hello", "--output", output]
                if enabled:
                    argv.append("--captions")
                with (patch.object(sys, "argv", argv), patch.object(wrapper, "load_engine", return_value=engine),
                      patch.object(wrapper, "stream", return_value=iter([b"\0\0" * 2400]))):
                    self.assertEqual(wrapper.main(), 0)
                sidecar = Path(output + ".captions.json")
                self.assertEqual(sidecar.exists(), enabled)
                if enabled:
                    self.assertEqual(json.loads(sidecar.read_text())["words"][-1]["end_ms"], 100)

    def test_daemon_sends_caption_after_pcm(self):
        engine = FakeEngine()
        engine.front = types.SimpleNamespace(verbalize=lambda text: "Doctor Ada")
        def stream(text, boundary=None, verbalize=True):
            engine.texts.append((text, verbalize))
            yield 0, np.full(4800, 0.25, np.float32)
        engine.stream = stream
        modules = {"flash": types.ModuleType("flash"), "flash.common": types.ModuleType("flash.common"),
                   "flash.common.append": types.SimpleNamespace(AppendOnly=FakeAppend),
                   "flash.common.stream": types.SimpleNamespace(HOP=3200, SR=24000)}
        out = io.BytesIO()
        with patch.dict(sys.modules, modules):
            wrapper.serve(engine, out, io.StringIO('{"text":"Dr. Ada"}\n'), captions_enabled=True)
        frames = parse(out.getvalue())
        self.assertEqual(frames[0], "READY 2")
        self.assertEqual(frames[2]["chunk"], 9600)
        self.assertEqual(frames[3]["captions"]["text"], "Dr. Ada")
        self.assertEqual(frames[3]["captions"]["words"][-1]["end_ms"], 200)
        self.assertEqual(frames[4], {"end": True})
        self.assertEqual(engine.texts, [("Ready.", True), ("Doctor Ada", False)])


if __name__ == "__main__":
    unittest.main()
