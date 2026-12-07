"""Run with python scripts/test-wrapper-common.py; needs numpy and Bash.

The tests use temporary files and fake engines; no models, GPU, or network.
PowerShell copy-path tests need Windows PowerShell or pwsh.
"""

import io
import importlib.util
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
import unittest
import wave
from contextlib import redirect_stderr
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import call, patch

import numpy as np

SCRIPTS = Path(__file__).resolve().parent
sys.path.insert(0, str(SCRIPTS / "lib"))

import copyspeech_wrapper_common as common


class CommonTests(unittest.TestCase):
    def test_read_text_prefers_utf8_file_and_reports_missing_input(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "text.txt"
            path.write_text("שלום 😀", encoding="utf-8")
            self.assertEqual(common.read_text(SimpleNamespace(text_file=str(path), text="ignored")), "שלום 😀")
        self.assertEqual(common.read_text(SimpleNamespace(text_file=None, text="hello")), "hello")
        stderr = io.StringIO()
        with redirect_stderr(stderr), self.assertRaises(SystemExit) as error:
            common.read_text(SimpleNamespace(text_file=None, text=""))
        self.assertEqual(error.exception.code, 2)
        self.assertEqual(stderr.getvalue(), "ERROR: provide --text or --text-file\n")

    def test_sentences_preserve_punctuation_and_whitespace(self):
        text = '  Hello! ” 次。  😀?\nLast  '
        self.assertEqual(common.split_sentences(text), ['  Hello! ', '” 次。  ', '😀?\n', 'Last  '])
        self.assertEqual(common.split_sentences(""), [])
        self.assertEqual(common.split_sentences("  "), ["  "])

    def test_word_timings_use_utf16_offsets_and_round_after_offset(self):
        self.assertEqual(common.utf16_len("😀 x"), 4)
        timings = common.word_timings("😀 hi", 100.0)
        self.assertEqual(timings, [
            {"text_start": 0, "text_end": 2, "start_ms": 0.0, "end_ms": 100.0 / 3},
            {"text_start": 3, "text_end": 5, "start_ms": 100.0 / 3, "end_ms": 100.0},
        ])
        self.assertEqual(common.offset_timings(timings, 2, 0.06), [
            {"text_start": 2, "text_end": 4, "start_ms": 0.1, "end_ms": 33.4},
            {"text_start": 5, "text_end": 7, "start_ms": 33.4, "end_ms": 100.1},
        ])
        self.assertEqual(common.word_timings(" \n", 100), [])

    def test_pcm16_clips_and_wav_keeps_format(self):
        pcm = common.pcm16(np.array([0, 0.5, -0.5, 2, -2], dtype=np.float32))
        self.assertEqual(np.frombuffer(pcm, "<i2").tolist(), [0, 16383, -16383, 32767, -32767])
        with tempfile.TemporaryDirectory() as tmp:
            path = str(Path(tmp) / "nested" / "audio.wav")
            common.write_wav(path, pcm, 24000, 1)
            with wave.open(path, "rb") as wav:
                self.assertEqual((wav.getframerate(), wav.getnchannels(), wav.getsampwidth()), (24000, 1, 2))
                self.assertEqual(wav.readframes(5), pcm)


class CudaTests(unittest.TestCase):
    def test_missing_nvidia_wheels_warn(self):
        stderr = io.StringIO()
        with patch.dict(sys.modules, {"nvidia": None}), redirect_stderr(stderr):
            common.enable_cuda_dlls()
        self.assertIn("no nvidia-* runtime wheels", stderr.getvalue())

    def test_non_windows_preloads_and_redirects_stdout(self):
        nvidia = SimpleNamespace(__path__=["wheel"])
        onnxruntime = SimpleNamespace(preload_dlls=lambda: print("preload noise"))
        stderr = io.StringIO()
        with (patch.dict(sys.modules, {"nvidia": nvidia, "onnxruntime": onnxruntime}),
              patch.object(common.os, "name", "posix"), redirect_stderr(stderr)):
            common.enable_cuda_dlls()
        self.assertEqual(stderr.getvalue(), "preload noise\n")

    def test_windows_registers_directories_and_prepends_path(self):
        nvidia = SimpleNamespace(__path__=["wheel"])
        with (patch.dict(sys.modules, {"nvidia": nvidia}),
              patch.dict(os.environ, {"PATH": "original"}),
              patch.object(common.os, "name", "nt"),
              patch.object(common.glob, "glob", side_effect=[["first"], ["second", "not-dir"]]),
              patch.object(common.os.path, "isdir", side_effect=lambda path: path != "not-dir"),
              patch.object(common.os, "add_dll_directory", create=True) as add):
            common.enable_cuda_dlls()
            self.assertEqual(add.call_args_list, [call("first"), call("second")])
            self.assertEqual(os.environ["PATH"], "first;second;original")


class InstalledLayoutTests(unittest.TestCase):
    def test_each_wrapper_imports_only_its_installed_sibling(self):
        engines = ["kale", "tiny-voca", "kitten", "kokoro", "piper", "pocket", "qwen", "tontaube-flash"]
        env = os.environ.copy()
        for name in ("PYTHONPATH", "PYTHONUTF8", "PYTHONIOENCODING"):
            env.pop(name, None)
        with tempfile.TemporaryDirectory() as tmp:
            for engine in engines:
                with self.subTest(engine=engine):
                    installed = Path(tmp) / engine / "scripts"
                    installed.mkdir(parents=True)
                    wrapper = installed / f"copyspeech-{engine}.py"
                    shutil.copyfile(SCRIPTS / "engines" / wrapper.name, wrapper)
                    args = [sys.executable, "-S", str(wrapper), "--help"]
                    missing = subprocess.run(args, cwd=tmp, env=env, capture_output=True, text=True, encoding="utf-8")
                    self.assertNotEqual(missing.returncode, 0)
                    self.assertIn("copyspeech_wrapper_common", missing.stderr)
                    shutil.copyfile(SCRIPTS / "lib" / "copyspeech_wrapper_common.py", installed / "copyspeech_wrapper_common.py")
                    present = subprocess.run(args, cwd=tmp, env=env, capture_output=True, text=True, encoding="utf-8")
                    self.assertEqual(present.returncode, 0, present.stderr)
                    self.assertIn("--serve", present.stdout)

class InstallerWiringTests(unittest.TestCase):
    def test_each_engine_copies_common_before_wrapper_on_both_platforms(self):
        families = {
            "install-engine": ("kale", "tiny-voca"),
            "install-extra-engines": ("kitten", "kokoro", "piper", "pocket", "qwen", "tontaube-flash"),
        }
        for family, engines in families.items():
            for ext in ("ps1", "sh"):
                source = (SCRIPTS / f"{family}.{ext}").read_text(encoding="utf-8")
                helper_call = ("Copy-WrapperCommon -ScriptsDir $scriptsDir" if ext == "ps1"
                               else 'copy_wrapper_common "$scripts_dir"')
                if ext == "ps1":
                    sections = re.split(r"(?m)^function Install-[\w-]+Engine \{", source)[1:]
                else:
                    sections = re.split(r"(?m)^install_[\w]+\(\) \{", source)[1:]
                self.assertEqual(source.count(helper_call), len(engines))
                for engine in engines:
                    with self.subTest(family=family, ext=ext, engine=engine):
                        marker = f'"engines/copyspeech-{engine}.py"' if ext == "ps1" else (
                            '"$src_dir/copyspeech-tontaube-flash.py"' if engine == "tontaube-flash"
                            else f'"$SCRIPT_DIR/engines/copyspeech-{engine}.py"'
                        )
                        matching = [section for section in sections if marker in section]
                        self.assertEqual(len(matching), 1)
                        section = matching[0]
                        self.assertEqual(section.count(helper_call), 1)
                        self.assertLess(section.index(helper_call), section.index(marker))

    def test_helper_copy_failure_does_not_replace_wrapper(self):
        families = ("install-engine", "install-extra-engines")
        for family in families:
            for ext in ("ps1", "sh"):
                with self.subTest(family=family, ext=ext), tempfile.TemporaryDirectory() as tmp:
                    root = Path(tmp)
                    source = (SCRIPTS / f"{family}.{ext}").read_text(encoding="utf-8")
                    installed = root / "installed"
                    installed.mkdir()
                    old = installed / "copyspeech-test.py"
                    old.write_text("old wrapper", encoding="utf-8")
                    helper = root / "lib" / "copyspeech_wrapper_common.py"
                    replacement = root / "replacement.py"
                    replacement.write_text("new wrapper", encoding="utf-8")
                    shell = (shutil.which("powershell.exe") or shutil.which("pwsh")) if ext == "ps1" else shutil.which("bash")
                    if shell is None:
                        if ext == "ps1" and os.name != "nt":
                            print(f"SKIP {family}.ps1 copy-path test: PowerShell not installed", file=sys.stderr)
                            continue
                        self.fail(f"{ext} copy-path test needs {'PowerShell' if ext == 'ps1' else 'bash'}")
                    if ext == "ps1":
                        match = re.search(r"(?ms)^function Copy-WrapperCommon \{\n.*?^\}\n", source)
                        assert match is not None
                        driver = root / "driver.ps1"
                        driver.write_text(
                            '$ErrorActionPreference = "Stop"\n'
                            + match.group()
                            + '\nfunction Write-InstallLine { param($Message, $Color) }\n'
                            + 'try { Copy-WrapperCommon -ScriptsDir $args[0]; '
                            + 'Copy-Item $args[1] $args[2] -Force } catch { exit 1 }\n',
                            encoding="utf-8",
                        )
                        command = [shell, "-NoProfile", "-ExecutionPolicy", "Bypass",
                                   "-File", str(driver), str(installed), str(replacement), str(old)]
                    else:
                        match = re.search(r"(?ms)^copy_wrapper_common\(\) \{\n.*?^\}\n", source)
                        assert match is not None
                        driver = root / "driver.sh"
                        driver.write_text(
                            'set -euo pipefail\nSCRIPT_DIR="$1"\n'
                            + 'log() { :; }\n'
                            + match.group()
                            + '\ncopy_wrapper_common "$2"\ncp -f "$3" "$4"\n',
                            encoding="utf-8",
                        )
                        command = [shell, str(driver), str(root), str(installed), str(replacement), str(old)]
                    failed = subprocess.run(command, cwd=tmp, capture_output=True)
                    self.assertNotEqual(failed.returncode, 0)
                    self.assertEqual(old.read_text(encoding="utf-8"), "old wrapper")
                    helper.parent.mkdir()
                    shutil.copyfile(SCRIPTS / "lib" / "copyspeech_wrapper_common.py", helper)
                    success = subprocess.run(command, cwd=tmp, capture_output=True)
                    self.assertEqual(success.returncode, 0, success.stderr)
                    self.assertEqual(old.read_text(encoding="utf-8"), "new wrapper")
                    self.assertEqual((installed / helper.name).read_bytes(), helper.read_bytes())

    def test_extra_installer_stops_before_replacing_existing_wrapper(self):
        for ext in ("ps1", "sh"):
            with self.subTest(ext=ext), tempfile.TemporaryDirectory() as tmp:
                root = Path(tmp)
                scripts = root / "scripts"
                lib = scripts / "lib"
                lib.mkdir(parents=True)
                (scripts / "engines").mkdir()
                shutil.copyfile(SCRIPTS / f"install-extra-engines.{ext}", scripts / f"install-extra-engines.{ext}")
                shutil.copyfile(SCRIPTS / "lib" / f"copyspeech-engine-install.{ext}",
                                lib / f"copyspeech-engine-install.{ext}")
                shutil.copyfile(SCRIPTS / "engines" / "copyspeech-kitten.py",
                                scripts / "engines" / "copyspeech-kitten.py")
                installed = root / "data" / "CopySpeech" / "engines" / "kitten"
                (installed / "scripts").mkdir(parents=True)
                (installed / "pyproject.toml").write_text("[project]\nname='fixture'\n", encoding="utf-8")
                (installed / "manifest.json").write_text("{}", encoding="utf-8")
                old = installed / "scripts" / "copyspeech-kitten.py"
                old.write_text("old wrapper", encoding="utf-8")
                env = os.environ.copy()
                env["COPYSPEECH_NONINTERACTIVE"] = "1"
                env["COPYSPEECH_INSTALL_LOG"] = ""
                env["COPYSPEECH_PAUSE_ON_EXIT"] = "0"
                if ext == "ps1":
                    if os.name != "nt":
                        print("SKIP PowerShell installer test: needs Windows", file=sys.stderr)
                        continue
                    uv = root / "uv.cmd"
                    uv.write_text("@echo off\r\nif \"%1\"==\"--version\" echo uv 9.9.9\r\nexit /b 0\r\n")
                    env["LOCALAPPDATA"] = str(root / "data")
                    env["USERPROFILE"] = str(root)
                    env["PATH"] = str(root) + os.pathsep + env["PATH"]
                    command = ["powershell.exe", "-NoProfile", "-ExecutionPolicy", "Bypass", "-File",
                               str(scripts / "install-extra-engines.ps1"), "-Engine", "kitten", "-Voices", "Rosie"]
                else:
                    uv = root / "uv"
                    uv.write_text('#!/usr/bin/env bash\nif [[ "${1:-}" == "--version" ]]; then echo "uv 9.9.9"; fi\nexit 0\n')
                    uv.chmod(0o755)
                    env["HOME"] = str(root)
                    env["XDG_DATA_HOME"] = str(root / "data")
                    env["PATH"] = str(root) + os.pathsep + env["PATH"]
                    command = ["bash", str(scripts / "install-extra-engines.sh"), "--engine", "kitten", "--voices", "Rosie"]
                failed = subprocess.run(command, cwd=tmp, env=env, capture_output=True, timeout=60)
                self.assertNotEqual(failed.returncode, 0, failed.stdout + failed.stderr)
                self.assertIn(b"helper copy failed", failed.stdout + failed.stderr)
                self.assertEqual(old.read_text(encoding="utf-8"), "old wrapper")


class RecordingOutput(io.BytesIO):
    def __init__(self):
        super().__init__()
        self.flush_positions = []

    def flush(self):
        self.flush_positions.append(self.tell())
        super().flush()


def load_wrapper(engine):
    path = SCRIPTS / "engines" / f"copyspeech-{engine}.py"
    spec = importlib.util.spec_from_file_location("wrapper_test_" + engine.replace("-", "_"), path)
    assert spec is not None and spec.loader is not None
    wrapper = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(wrapper)
    return wrapper


class StreamTests(unittest.TestCase):
    def test_sentence_engines_keep_pcm_and_cumulative_utf16_captions(self):
        text = "😀 Hi. Next!"
        samples = np.array([0.5, -0.5], dtype=np.float32)
        expected_pcm = b"\xff\x3f\x01\xc0"
        for engine in ("kale", "kitten", "tiny-voca", "qwen"):
            with self.subTest(engine=engine):
                wrapper = load_wrapper(engine)
                if engine == "kale":
                    synth = patch.object(wrapper, "synthesize", return_value=samples)
                    args = (None, "voice", 1.0, text)
                elif engine == "tiny-voca":
                    synth = patch.object(wrapper, "synthesize", return_value=samples)
                    args = (None, lambda _: object(), 0, 1.0, text)
                elif engine == "kitten":
                    synth = patch.object(wrapper, "SAMPLE_RATE", 24000)
                    args = (SimpleNamespace(generate=lambda **_: samples), "voice", 1.0, text)
                else:
                    synth = patch.object(wrapper, "pcm16", wraps=wrapper.pcm16)
                    args = (SimpleNamespace(generate_custom_voice=lambda **_: ([samples], 24000)), "voice", text)
                with synth:
                    chunks = list(wrapper.stream(*args))
                self.assertEqual([(chunk[0], chunk[1], chunk[2]) for chunk in chunks],
                                 [(expected_pcm, 24000, 1), (expected_pcm, 24000, 1)])
                self.assertEqual(chunks[0][3]["text"], "😀 Hi. ")
                self.assertEqual(chunks[1][3]["text"], text)
                self.assertEqual([(word["text_start"], word["text_end"]) for word in chunks[1][3]["words"]],
                                 [(0, 2), (3, 6), (7, 12)])
                self.assertEqual(chunks[1][3]["words"][-1]["end_ms"], 0.2)
                with self.assertRaises(ValueError):
                    list(wrapper.stream(*args[:-1], "  "))


class DaemonTests(unittest.TestCase):
    def test_frames_errors_warmup_and_flush_order(self):
        engines = ["kale", "tiny-voca", "kitten", "kokoro", "piper", "pocket", "qwen", "tontaube-flash"]
        for engine in engines:
            with self.subTest(engine=engine):
                wrapper = load_wrapper(engine)
                output = RecordingOutput()
                requests = io.StringIO('{"text":"Hi"}\n{"text":"bad"}\n')
                calls = []
                captions = {"text": "Hi", "words": [{"text_start": 0, "text_end": 2, "start_ms": 0, "end_ms": 1}]}

                def fake_stream(*args, **kwargs):
                    text = next(arg for arg in args if arg in ("Ready.", "Hi", "bad"))
                    calls.append(text)
                    if text == "bad":
                        raise ValueError("fake failure")
                    for pcm in (b"\x01\x00", b"\x02\x00"):
                        if engine == "tontaube-flash":
                            yield pcm
                        elif engine == "pocket":
                            yield pcm, 24000, 1
                        else:
                            yield pcm, 24000, 1, captions

                with patch.object(wrapper, "stream", fake_stream):
                    if engine == "tontaube-flash":
                        model = SimpleNamespace(front=SimpleNamespace(verbalize=lambda text: text))
                        result = wrapper.serve(model, output, requests, captions_enabled=True)
                    else:
                        fake_stdout = SimpleNamespace(buffer=output)
                        args = {
                            "kale": (None, "voice", 1.0),
                            "tiny-voca": (None, None, 0, 1.0),
                            "kitten": (None, "voice", 1.0),
                            "kokoro": (None, "voice", None),
                            "piper": (None,),
                            "pocket": (None, None),
                            "qwen": (None, "voice"),
                        }[engine]
                        with patch.object(sys, "stdin", requests), patch.object(sys, "stdout", fake_stdout):
                            result = wrapper.serve(*args)
                self.assertEqual(result, 0)
                self.assertEqual(calls, (["Hi", "bad"] if engine == "qwen" else ["Ready.", "Hi", "bad"]))

                wire = output.getvalue()
                self.assertTrue(wire.startswith(b"READY 2\n"))
                self.assertEqual(output.flush_positions[0], len(b"READY 2\n"))
                pos = len(b"READY 2\n")
                frames = []
                chunk_ends = []
                while pos < len(wire):
                    end = wire.index(b"\n", pos)
                    frame = json.loads(wire[pos:end])
                    pos = end + 1
                    if "chunk" in frame:
                        frame["bytes"] = wire[pos:pos + frame["chunk"]]
                        pos += frame["chunk"]
                        chunk_ends.append(pos)
                    frames.append(frame)
                self.assertEqual(frames[0], {"ok": True, "sample_rate": 24000, "channels": 1, "bits_per_sample": 16})
                self.assertEqual([frame["bytes"] for frame in frames if "chunk" in frame], [b"\x01\x00", b"\x02\x00"])
                self.assertEqual(frames[-2:], [{"end": True}, {"ok": False, "error": "fake failure"}])
                caption_indices = [index for index, frame in enumerate(frames) if "captions" in frame]
                chunk_indices = [index for index, frame in enumerate(frames) if "chunk" in frame]
                if engine == "pocket":
                    self.assertEqual(caption_indices, [])
                elif engine == "tontaube-flash":
                    self.assertEqual(len(caption_indices), 1)
                    self.assertGreater(caption_indices[0], chunk_indices[-1])
                    self.assertEqual(frames[caption_indices[0]]["captions"]["text"], "Hi")
                else:
                    self.assertEqual(caption_indices, [index - 1 for index in chunk_indices])
                    self.assertEqual(frames[caption_indices[-1]]["captions"], captions)
                if engine in ("kokoro", "piper", "tontaube-flash"):
                    for end in chunk_ends:
                        self.assertIn(end, output.flush_positions)
                else:
                    for end in chunk_ends:
                        self.assertNotIn(end, output.flush_positions)


if __name__ == "__main__":
    unittest.main()
