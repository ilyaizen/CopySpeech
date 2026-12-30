#!/usr/bin/env python3
"""Download the NeuTTS Mini 1 weights (used by install-extra-engines.sh/.ps1).

Fetches the pinned release of neuphonic/neutts-mini-1 into --dest:

    config.json
    neutts-backbone-q8_0.gguf   the 37M backbone, Q8_0 (~51.6 MB)
    neutts-decoder-q8_0.gguf    the audio decoder, Q8_0 (~23.3 MB)
    LICENSE, licenses/*         NeuTTS Open License 1.1 and third-party terms

The repo is gated: Hugging Face needs an account that has accepted the model's
terms, and a read token. The token is read the standard way (HF_TOKEN, or the
cache the `hf auth login` / huggingface_hub login wrote) and never printed.
Nothing here works without the accepted terms; the script prints the exact
steps when the Hub refuses the download.

Licensing: NeuTTS Open License 1.1. Free research use and limited commercial
use; large-revenue commercial deployments need a paid licence from Neuphonic.
"""

import argparse
import hashlib
import os
import sys

REPO = "neuphonic/neutts-mini-1"
# The commit neutts 2.1.0 opens (neutts/_hub.py RELEASE); pinned so an upstream
# push cannot change what the installer verifies against.
REVISION = "0d00c58515ae2063ef41a9781a64005a0bab6ed0"
PATTERNS = [
    "config.json",
    "neutts-backbone-q8_0.gguf",
    "neutts-decoder-q8_0.gguf",
    "LICENSE",
    "licenses/*",
]
SHA256 = {
    "neutts-backbone-q8_0.gguf": "03385d49ed39ff33cb560cb996b4d687c2bd504d9f9cc4bc1e829ee6deb7c119",
    "neutts-decoder-q8_0.gguf": "3d08dd4dc9ba827b15aa14dc6e3f84bf5fee78d72f4e70ceb204090025bdc72d",
}
PAGE = f"https://huggingface.co/{REPO}"


def _sha256(path: str) -> str:
    digest = hashlib.sha256()
    with open(path, "rb") as handle:
        for block in iter(lambda: handle.read(1 << 20), b""):
            digest.update(block)
    return digest.hexdigest()


def _access_help(reason: str) -> str:
    return (
        f"Cannot download {REPO}: {reason}\n"
        f"  1. Sign in (or sign up) at {PAGE} and accept the model's terms.\n"
        "  2. Log in once with a read token: run 'hf auth login' (from "
        "'uv tool install huggingface_hub'), or set HF_TOKEN.\n"
        "  3. Re-run the installer."
    )


def main() -> int:
    parser = argparse.ArgumentParser(description="Fetch NeuTTS Mini 1 weights")
    parser.add_argument("--dest", required=True, help="Folder to write weights into")
    args = parser.parse_args()

    try:
        from huggingface_hub import snapshot_download
        from huggingface_hub.errors import (
            GatedRepoError,
            HfHubHTTPError,
            LocalEntryNotFoundError,
        )
    except ImportError:
        print(
            "ERROR: huggingface_hub is missing from this engine environment; "
            "re-run the installer without --skip-model-download",
            file=sys.stderr,
        )
        return 1

    os.makedirs(args.dest, exist_ok=True)
    try:
        snapshot_download(
            repo_id=REPO,
            revision=REVISION,
            local_dir=args.dest,
            allow_patterns=PATTERNS,
        )
    except GatedRepoError as error:
        print("ERROR: " + _access_help("the repo is gated"), file=sys.stderr)
        print(f"  ({error})", file=sys.stderr)
        return 1
    except HfHubHTTPError as error:
        status = error.response.status_code if error.response is not None else "?"
        if status in (401, 403):
            print("ERROR: " + _access_help(f"HTTP {status}"), file=sys.stderr)
        else:
            print(f"ERROR: download failed: {error}", file=sys.stderr)
        return 1
    except (ConnectionError, LocalEntryNotFoundError) as error:
        print(f"ERROR: download failed (no network?): {error}", file=sys.stderr)
        return 1

    for name, expected in SHA256.items():
        path = os.path.join(args.dest, name)
        if not os.path.isfile(path):
            print(f"ERROR: {name} missing after download: {path}", file=sys.stderr)
            return 1
        actual = _sha256(path)
        if actual != expected:
            print(
                f"ERROR: {name} sha256 mismatch: got {actual}, expected {expected}",
                file=sys.stderr,
            )
            return 1

    print(f"NeuTTS Mini 1 weights ready in {args.dest}.")
    print(
        "License: NeuTTS Open License 1.1 (LICENSE beside the weights). Free research "
        "use and limited commercial use; large-revenue commercial deployments need a "
        "paid license from Neuphonic."
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
