#!/usr/bin/env python3
"""Pinned downloads for the Tontaube Flash engine (used by the installers and the wrapper).

One module owns every pin, so the installers and `copyspeech-tontaube-flash.py` cannot
drift apart. Everything is fetched from a fixed commit, tag, or revision, and every
file is checked against a sha256 before it is used:

  * upstream Python package (code only)  github.com/craitech/tontaube, tag v1.2.0
  * prebuilt native libraries            the v1.2.0 release assets
  * weights                              TontaubeAI/TontaubeV1.1-Flash, fixed revision

Layout under <engine_dir> (nothing leaves the engine dir; uninstall removes it all):

    upstream/flash/...    pinned Python sources (Apache-2.0), plus LICENSE, NOTICE,
                          THIRD_PARTY_NOTICES
    weights/              config.json, web/*.bin (CPU), gpu/*.safetensors (CUDA,
                          only with --gpu), plus the weights' LICENSE, NOTICE,
                          THIRD_PARTY_NOTICES.md
    cache/flash/          the prebuilt libraries (what upstream calls its cache dir)

Licensing: code and weights are Apache-2.0. Redistributions must keep the NOTICE
files; this module downloads them beside the files they cover. Parts derived from
third-party models (Qwen3-0.6B-Base, VibeVoice, AP-BWE) keep their own licenses, see
weights/THIRD_PARTY_NOTICES.md. Generated speech must not be used to impersonate
people or to mislead; disclose synthetic speech where it could pass for a recording.

CLI (run with the engine's Python):
    python tontaube_assets.py --engine-dir DIR [--gpu]    download and verify everything
    python tontaube_assets.py --check-platform [--gpu]    exit 2 when this host is unsupported
"""

import argparse
import hashlib
import http.client
import os
import platform
import re
import sys
import urllib.error
import urllib.request
from pathlib import Path

TAG = "v1.2.0"
COMMIT = "3c2f3d75d3c3583268ca12d2d73edb27d23e9bde"  # what the v1.2.0 tag points at
WEIGHTS_REPO = "TontaubeAI/TontaubeV1.1-Flash"
WEIGHTS_REVISION = "7f320ee371f27742afff24ad5216e28287ea5b50"

RAW_URL = f"https://raw.githubusercontent.com/craitech/tontaube/{COMMIT}"
RELEASE_URL = f"https://github.com/craitech/tontaube/releases/download/{TAG}"
WEIGHTS_URL = f"https://huggingface.co/{WEIGHTS_REPO}/resolve/{WEIGHTS_REVISION}"

# path in the repo at COMMIT -> (sha256, bytes). Stored under <engine_dir>/upstream/.
UPSTREAM_FILES = {
    "flash/__init__.py": ("b733707a820c257f6af2a84bc2ecd596c3c2032adca1d6eae871290b6be6764d", 79),
    "flash/cpu/__init__.py": (
        "671fd06ca8d49c65bf1fd8f554954ad6c09ec071ec0973879dc605b29a382007",
        49,
    ),
    "flash/cpu/engine.py": ("cd061bdcf66c31f85c995c823469ea2edc34887921dd66524dc9f2d44619e856", 15734),
    "flash/common/__init__.py": (
        "d77917e6332f9e35b9209add50bb63ef16dda3e2b4c2c8a9d1cbaf8b46acccd9",
        97,
    ),
    "flash/common/append.py": ("18bfc9f2e4a1a86ea03669ae14dd5277b3a9ece8d5395ec452711bf6797312a8", 5456),
    "flash/common/build.py": ("f528d4ceac2bd9ccddf03fd554492fb2f714736b9391fa2bc22189eb7fd26e4c", 13504),
    "flash/common/frontend.py": (
        "c2b874534b0336f1709a8e41428aa53e5c46996bb446fcacde7ded4479b117ba",
        2498,
    ),
    "flash/common/stream.py": ("bb90eff076bcbe24d6de613c03385a319a251ecb1d042bc18c877fcec01f7baf", 4411),
    "LICENSE": ("c71d239df91726fc519c6eb72d318ec65820627232b2f796219e87dcf35d0ab4", 11357),
    "NOTICE": ("99cdf0067831668cdc5d9118982ce944cb178e6886af14f87cee5e44891527d2", 88),
    "THIRD_PARTY_NOTICES": ("e0f17237643ccf0e39097831a9183065179908423f7532384feab84432dcf646", 3784),
}
# GPU engine sources (CUDA, Triton). Fetched only with --gpu.
UPSTREAM_GPU_FILES = {
    "flash/gpu/__init__.py": ("bcf8a5afa0afcc54d61bdbb18a3c2ac4b90e0893ec5419e2cd599769975904bb", 55),
    "flash/gpu/engine.py": ("ec735c9a070b659abdd77324951287ddcacf5427d9d8041296110d59f540faf7", 53466),
    "flash/gpu/kernels.py": ("0fa027007cd9d2aa9eee7e27e767bd0691a4dfe1666b702ea96ef84d45c403f2", 48016),
    "flash/gpu/bwe.py": ("eab821f242a80e484356dbda74496d66f47070499506323461da5e47e7bcc7c7", 14925),
    "flash/gpu/detector.py": ("45eafe1e4c8a681d40d595ed1fb47fcfb2fa980df21bd3e991e831c277fea9a0", 10427),
    "flash/gpu/redraw.py": ("f76b27a88c4d4279d375601d236003319c6cc14b47dde3b6f4fd77712fb2f640", 19425),
    "flash/gpu/tuning.json": ("e0be1affbe94b8f997dae5564afcf59800b9224007d00c77a2bf3d6d74ed293f", 1669),
}

# Weights, relative to <engine_dir>/weights/. Same names as the HF repo.
NOTICE_FILES = {
    "LICENSE": ("c71d239df91726fc519c6eb72d318ec65820627232b2f796219e87dcf35d0ab4", 11357),
    "NOTICE": ("8e47e4fffee8f3f5e9256a18474b9d0a715e20c2566680ef331ce83bf9249f3b", 63),
    "THIRD_PARTY_NOTICES.md": ("a9fb04a27ec12107f7964bbac8b2649555100906e324a59424d2abcd600177c8", 2463),
}
WEIGHT_FILES_CPU = {
    "config.json": ("344d524c8618b3c9bdeb291d6c3c41909bc682108bcae21739584423a519f3d8", 898),
    "web/detector.bin": ("a49e83ddc1abf0cf1612c2dfa93d5a386a931bd16bd6fbf0dacc4eb82b46ad20", 164612),
    "web/lm.bin": ("5651426010ba71500201b2084fe2d3ed9954c09710cf37f2cb7046c4cd885653", 249514180),
    "web/misc.bin": ("d73cc5a91d286fbcdd50a8ac5f80c8527da6664ed3c39a598171c62bd000c236", 57404224),
    "web/vv.bin": ("e24d8742adb53b324c1e57eb83228eb9be70f800dd6f5320827058aadde0a9d4", 364337348),
}
WEIGHT_FILES_GPU = {
    "gpu/detector.safetensors": (
        "d7f05ba8c6cd303fd8829b4dfc8e4c7329c75057726a965ae4dc8ec44c94f4c4",
        163300,
    ),
    "gpu/lm_int4.safetensors": (
        "a045b35d7156a53d5fee0db30901ba2e753887fbd8c7bc5c01e1d7f1ede97a21",
        249507312,
    ),
    "gpu/misc_mix.safetensors": (
        "d20d9ad226a6ef78dc3ea634c6619640dd9bbed6d681ba9ce7f7b3479a586d52",
        85842640,
    ),
    "gpu/vv_int8.safetensors": (
        "882570242d9647e18d899900b7ba9a349202cb5a2a480685f551c2f2c542182d",
        358678756,
    ),
}

# (system tag, machine) -> kind -> (file name, sha256, bytes). The CPU library holds the
# engine and the text front end; the text-only library is what the GPU engine loads.
LIBRARIES = {
    ("windows", "x86_64"): {
        "cpu": (
            "libflash_cpu-windows-x86_64-0c1fbc64d3c62be2.dll",
            "6d87c2da407cb93b91d4085bcb4da52ed02f667b963e400758ed75ee022204ed",
            4947968,
        ),
        "text": (
            "libflash_text-windows-x86_64-68f8001881aaa772.dll",
            "2dce2005e7939a1e4ab54921e2900c049ac4c283bade5712ce95b2e7542365c4",
            3287040,
        ),
    },
    ("linux", "x86_64"): {
        "cpu": (
            "libflash_cpu-linux-x86_64-9de6f2f8c9435b5c.so",
            "a46efd01150efc53b06f13eb18a90a1b1aeacbba329e888f252d82e2cfcd6ef1",
            6148400,
        ),
        "text": (
            "libflash_text-linux-x86_64-674fb0398d157319.so",
            "a2b456a951b7514fe6cf16aed9a4fa70a3ac379aee256e61d63a77c3f02b15a4",
            5238040,
        ),
    },
    ("linux", "aarch64"): {
        "cpu": (
            "libflash_cpu-linux-aarch64-12d93542ac0209e2.so",
            "ec1f7ebf9b23a4edcde131da767650551fc61fec7a7f550776b8386fdbb172fa",
            5744368,
        ),
        "text": (
            "libflash_text-linux-aarch64-635cf8a3eb44b702.so",
            "d58dccfb470e8edc176d29ff508402ce4ef84e703b652a7a996d3ca2601d262a",
            5046336,
        ),
    },
    ("macos", "aarch64"): {
        "cpu": (
            "libflash_cpu-macos-aarch64-332d0a4689ef9ace.dylib",
            "f5d35bf258effff7c021f1a1e933cafffdaa452b911f06cf14b5b27701ca47bf",
            2838656,
        ),
        "text": (
            "libflash_text-macos-aarch64-b3f66c12149ceca2.dylib",
            "2b225c6f3e875a021997f5c6c3fc6cd2dc209b7814117e46f8ddd6f7759a7f85",
            2209216,
        ),
    },
}
# The GPU engine needs Triton and CUDA: Windows x86_64 (triton-windows) and Linux x86_64.
GPU_PLATFORMS = {("windows", "x86_64"), ("linux", "x86_64")}

TIMEOUT_SEC = 60
RETRIES = 4
USER_AGENT = "CopySpeech-installer (tontaube)"


class AssetError(RuntimeError):
    """A download failed or a file does not match its pin."""


class UnsupportedPlatform(AssetError):
    """No pinned build exists for this operating system and CPU."""


def host_key(system: str | None = None, machine: str | None = None) -> tuple[str, str]:
    """(system tag, machine) of this host, e.g. ("windows", "x86_64").

    Raises UnsupportedPlatform when no prebuilt library is pinned for it. There is no
    source-build fallback: a wrong-architecture library would fail later and less clearly.
    """
    system = system or platform.system()
    machine = (machine or platform.machine()).lower()
    tag = {"Windows": "windows", "Linux": "linux", "Darwin": "macos"}.get(system, system.lower())
    arch = {"amd64": "x86_64", "x64": "x86_64", "arm64": "aarch64"}.get(machine, machine)
    if (tag, arch) not in LIBRARIES:
        supported = ", ".join(f"{s} {m}" for s, m in LIBRARIES)
        raise UnsupportedPlatform(
            f"Tontaube Flash has no pinned build for {tag} {arch}. Supported: {supported}."
        )
    return tag, arch


def check_gpu_platform(key: tuple[str, str]) -> None:
    if key not in GPU_PLATFORMS:
        raise UnsupportedPlatform(
            f"Tontaube Flash CUDA is not available on {key[0]} {key[1]}. "
            "It needs an NVIDIA GPU on Windows x86_64 or Linux x86_64."
        )


def sha256_file(path: Path) -> str:
    digest = hashlib.sha256()
    with open(path, "rb") as handle:
        for block in iter(lambda: handle.read(4 * 1024 * 1024), b""):
            digest.update(block)
    return digest.hexdigest()


def matches(path: Path, sha256: str, size: int | None = None) -> bool:
    """True when `path` exists, has the pinned size, and hashes to the pin."""
    if not path.is_file():
        return False
    if size is not None and path.stat().st_size != size:
        return False
    return sha256_file(path) == sha256


_CONTENT_RANGE = re.compile(r"^bytes (\d+)-(\d+)/(\d+|\*)$")


def _copy_capped(response, handle, limit: int, part: Path, name: str) -> None:
    """Copy at most `limit` bytes. More than the pinned size is a wrong file: fail loud."""
    written = 0
    while True:
        block = response.read(min(1024 * 1024, limit - written + 1))
        if not block:
            return
        written += len(block)
        if written > limit:
            handle.close()
            part.unlink(missing_ok=True)
            raise AssetError(f"{name}: server sent more bytes than the pinned size")
        handle.write(block)


def _body_offset(response, have: int, size: int, part: Path, name: str) -> int:
    """Where this response's body starts in the file, or raise for a wrong/unusable reply.

    200 (or a file:// reply) is the whole file, so it starts at 0 even when we asked for
    a Range (the server ignored it). 206 must start exactly at `have` and belong to a
    file of the pinned size.
    """
    status = getattr(response, "status", None)
    headers = response.headers
    length = headers.get("Content-Length")
    if status in (200, None):
        if length is not None and int(length) != size:
            part.unlink(missing_ok=True)
            raise AssetError(f"{name}: Content-Length {length} does not match pinned size {size}")
        return 0
    if status == 206 and have:
        found = _CONTENT_RANGE.match(headers.get("Content-Range", ""))
        if not found or int(found[1]) != have or found[3] not in (str(size), "*"):
            part.unlink(missing_ok=True)
            raise AssetError(f"{name}: unusable Content-Range {headers.get('Content-Range')!r}")
        if length is not None and int(length) != size - have:
            part.unlink(missing_ok=True)
            raise AssetError(f"{name}: Content-Length {length} does not match the requested range")
        return have
    part.unlink(missing_ok=True)
    raise AssetError(f"{name}: unexpected HTTP status {status}")


def download(url: str, dest: Path, sha256: str, size: int, log=print) -> None:
    """Fetch `url` to `dest` (pinned `size` bytes), resuming a partial file, and verify.

    The file appears at `dest` only after it has the pinned size and matches the sha256.

    * A body that ends early (reset, timeout, short read) keeps the partial file and the
      next try resumes with a Range request. Tries are bounded by RETRIES; running out
      raises and leaves the partial file for the next run.
    * A server that ignores Range (HTTP 200) restarts the file from byte 0.
    * HTTP 416 means the partial file does not fit the server's file: it is deleted and
      the file is fetched again from byte 0. Partial files larger than `size` are deleted
      up front.
    * A complete file with the wrong sha256 is deleted and raises. If it had been resumed
      from an earlier partial, the download restarts once from byte 0 first, because the
      old partial may be the corrupt part; a second mismatch raises.
    * More bytes than `size`, a wrong Content-Length or Content-Range, and 4xx other than
      416 raise at once.
    """
    dest.parent.mkdir(parents=True, exist_ok=True)
    part = dest.with_name(dest.name + ".part")
    name = dest.name
    if part.exists() and part.stat().st_size > size:
        log(f"  discarding oversized partial file: {part.name}")
        part.unlink()
    resumed = part.exists() and part.stat().st_size > 0
    restarted = False
    attempt = 0
    last_error: Exception | str | None = None
    while True:
        have = part.stat().st_size if part.exists() else 0
        if have == size:
            actual = sha256_file(part)
            if actual == sha256:
                os.replace(part, dest)
                return
            part.unlink()
            if not resumed or restarted:
                raise AssetError(f"sha256 mismatch for {name}: got {actual}, expected {sha256}")
            log(f"  sha256 mismatch after resume, restarting {name} from byte 0")
            restarted, resumed = True, False
            continue
        if attempt >= RETRIES:
            raise AssetError(f"download failed after {RETRIES} tries: {url}: {last_error}")
        attempt += 1
        headers = {"User-Agent": USER_AGENT}
        if have:
            headers["Range"] = f"bytes={have}-"
            resumed = True
        try:
            with urllib.request.urlopen(
                urllib.request.Request(url, headers=headers), timeout=TIMEOUT_SEC
            ) as response:
                start = _body_offset(response, have, size, part, name)
                if not start:  # whole file again (no partial, or Range ignored)
                    resumed = False
                with open(part, "ab" if start else "wb") as handle:
                    _copy_capped(response, handle, size - start, part, name)
            if part.stat().st_size < size:
                last_error = f"body ended at {part.stat().st_size} of {size} bytes"
        except urllib.error.HTTPError as exc:
            exc.close()
            if exc.code == 416 and have:  # stale partial: it does not fit the server's file
                log(f"  server rejected the partial file (HTTP 416), restarting {name}")
                part.unlink(missing_ok=True)
                resumed = False
                last_error = exc
            elif 400 <= exc.code < 500:
                raise AssetError(f"download failed: HTTP {exc.code} for {url}") from exc
            else:
                last_error = exc
        except (urllib.error.URLError, http.client.HTTPException, OSError) as exc:
            last_error = exc  # timeout, reset, IncompleteRead: keep the partial and resume


def ensure(url: str, dest: Path, sha256: str, size: int, log=print) -> None:
    """Skip a verified existing file; otherwise download. Never touches other files."""
    if matches(dest, sha256, size):
        log(f"  ok (verified): {dest.name}")
        return
    if dest.exists():
        log(f"  replacing (pin mismatch): {dest.name}")
    log(f"  downloading {dest.name} ({size / 1048576:.1f} MiB)")
    download(url, dest, sha256, size, log)
    log(f"  verified: {dest.name}")


def upstream_dir(engine_dir: Path) -> Path:
    return engine_dir / "upstream"


def weights_dir(engine_dir: Path) -> Path:
    return engine_dir / "weights"


def cache_dir(engine_dir: Path) -> Path:
    return engine_dir / "cache"


def library_path(engine_dir: Path, kind: str, key: tuple[str, str] | None = None) -> Path:
    name, _, _ = LIBRARIES[key or host_key()][kind]
    return cache_dir(engine_dir) / "flash" / name


def verify_library(engine_dir: Path, kind: str) -> Path:
    """The pinned library for this host, hash-checked. Raises when missing or altered."""
    key = host_key()
    name, sha256, size = LIBRARIES[key][kind]
    path = library_path(engine_dir, kind, key)
    if not path.is_file():
        raise AssetError(f"native library missing: {path}; re-run the Tontaube installer")
    if not matches(path, sha256, size):
        raise AssetError(f"native library {name} does not match its pin; re-run the installer")
    return path


def verify_upstream(engine_dir: Path, gpu: bool = False) -> Path:
    """The pinned upstream package folder, hash-checked file by file."""
    root = upstream_dir(engine_dir)
    for relative, (sha256, size) in {**UPSTREAM_FILES, **(UPSTREAM_GPU_FILES if gpu else {})}.items():
        if not matches(root / relative, sha256, size):
            raise AssetError(f"upstream file {relative} is missing or altered; re-run the installer")
    return root


def verify_weights(engine_dir: Path, gpu: bool, deep: bool = False) -> Path:
    """The weights folder. Size is checked always; sha256 only with deep (slow, ~700 MB)."""
    root = weights_dir(engine_dir)
    pins = dict(WEIGHT_FILES_CPU)
    if gpu:
        pins.update(WEIGHT_FILES_GPU)
    for relative, (sha256, size) in pins.items():
        path = root / relative
        if not path.is_file() or path.stat().st_size != size:
            raise AssetError(f"weight file missing or wrong size: {path}; re-run the installer")
        if deep and sha256_file(path) != sha256:
            raise AssetError(f"weight file {relative} does not match its pin; re-run the installer")
    return root


def ensure_all(engine_dir: Path, gpu: bool = False, log=print, urls: dict | None = None) -> None:
    """Download and verify everything this host needs. Safe to re-run: verified files stay."""
    urls = urls or {"raw": RAW_URL, "release": RELEASE_URL, "weights": WEIGHTS_URL}
    key = host_key()
    if gpu:
        check_gpu_platform(key)
    log("  Upstream code (v1.2.0, Apache-2.0)...")
    for relative, (sha256, size) in {**UPSTREAM_FILES, **(UPSTREAM_GPU_FILES if gpu else {})}.items():
        ensure(f"{urls['raw']}/{relative}", upstream_dir(engine_dir) / relative, sha256, size, log)
    log("  Native libraries...")
    for kind in ("cpu", "text") if gpu else ("cpu",):
        name, sha256, size = LIBRARIES[key][kind]
        ensure(f"{urls['release']}/{name}", library_path(engine_dir, kind, key), sha256, size, log)
    log("  Weights (about 670 MB" + (", plus 700 MB for CUDA" if gpu else "") + ")...")
    pins = {**NOTICE_FILES, **WEIGHT_FILES_CPU, **(WEIGHT_FILES_GPU if gpu else {})}
    for relative, (sha256, size) in pins.items():
        ensure(f"{urls['weights']}/{relative}", weights_dir(engine_dir) / relative, sha256, size, log)


def main() -> int:
    parser = argparse.ArgumentParser(description="Fetch and verify Tontaube Flash assets")
    parser.add_argument("--engine-dir", type=Path, help="Engine folder to fill")
    parser.add_argument("--gpu", action="store_true", help="Also fetch the CUDA weights and library")
    parser.add_argument("--check-platform", action="store_true", help="Only check host support")
    args = parser.parse_args()
    try:
        key = host_key()
        if args.gpu:
            check_gpu_platform(key)
        if args.check_platform:
            print(f"supported: {key[0]} {key[1]}")
            return 0
        if not args.engine_dir:
            parser.error("--engine-dir is required unless --check-platform is given")
        ensure_all(args.engine_dir, gpu=args.gpu)
    except UnsupportedPlatform as exc:
        print(f"ERROR: {exc}", file=sys.stderr)
        return 2
    except AssetError as exc:
        print(f"ERROR: {exc}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
