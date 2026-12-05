#!/usr/bin/env bash
#
# Installs TontaubeV1.1 Flash for CopySpeech via uv (macOS and Linux port of
# install-tontaube-flash.ps1). CPU by default, CUDA optional (Linux only).
#
# Creates a uv-managed project under $XDG_DATA_HOME/CopySpeech/engines/tontaube-flash
# (or the macOS equivalent) on Python 3.12, installs numpy, then downloads pinned
# assets with a sha256 check each (scripts/tontaube-flash/tontaube_assets.py):
# the upstream Python package (tag v1.2.0, code only), the prebuilt native engine
# library from the v1.2.0 release, and the weights (Hugging Face
# TontaubeAI/TontaubeV1.1-Flash at a fixed revision, about 670 MB).
# Everything stays inside the engine folder: upstream/, weights/, cache/.
#
# CPU: Linux x86_64, Linux arm64 (aarch64) and macOS Apple silicon. Any other machine
# fails here, loudly. The Linux arm64 build uses the pinned upstream v1.2.0 aarch64
# libraries (hash-checked); this installer's authors have not run it on arm64 hardware.
# --cuda (Linux x86_64 with an NVIDIA GPU): adds PyTorch 2.9.1, Triton, and 700 MB of
# GPU weights, then verifies with a real CUDA synthesis. The first CUDA load compiles
# kernels for about a minute (cached in cache/triton) and needs a C compiler (gcc).
# The CUDA engine never falls back to the CPU: if the check fails this script exits 1
# and the CPU engine stays installed. The Linux CUDA path is not yet verified on real
# hardware by this installer's authors; the Windows path is.
#
# Licensing: code and weights Apache-2.0; the NOTICE files stay beside them. Parts
# derived from third-party models keep their licenses (weights/THIRD_PARTY_NOTICES.md).
# Never use the voice to impersonate people or to mislead; disclose synthetic speech
# where it could pass for a recording.

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=lib/copyspeech-engine-install.sh
source "$SCRIPT_DIR/lib/copyspeech-engine-install.sh"

FORCE=0
CUDA=0
SMOKE_TEST=0
VOICES=()

usage() {
    echo "Usage: ./scripts/install-tontaube-flash.sh [--force] [--cuda] [--smoke-test] [--voices <id> [<id>...]]"
}

while (( $# > 0 )); do
    case "$1" in
        --force) FORCE=1; shift ;;
        --cuda) CUDA=1; shift ;;
        --smoke-test) SMOKE_TEST=1; shift ;;
        --voices)
            shift
            # Voice ids never start with "--"; the next flag (or arg end)
            # terminates the list.
            while (( $# > 0 )) && [[ "$1" != --* ]]; do
                VOICES+=("$1")
                shift
            done
            ;;
        -h|--help) usage; exit 0 ;;
        *) echo "Unknown option: $1" >&2; usage >&2; exit 2 ;;
    esac
done

write_engine_banner "Tontaube Flash Installer"

# Fail before touching disk: only the pinned Linux x86_64, Linux arm64 (aarch64)
# and Apple silicon builds exist, and CUDA exists only on Linux x86_64.
OS_NAME="$(uname -s)"
ARCH_NAME="$(uname -m)"
case "$OS_NAME/$ARCH_NAME" in
    Linux/x86_64) ;;
    Linux/aarch64|Linux/arm64)
        if (( CUDA )); then
            log C_RED "  [ERROR] --cuda is not available on Linux arm64 (the CUDA engine needs Linux x86_64)."
            exit 1
        fi
        ;;
    Darwin/arm64)
        if (( CUDA )); then
            log C_RED "  [ERROR] --cuda is not available on macOS (no CUDA on Apple silicon)."
            exit 1
        fi
        ;;
    *)
        log C_RED "  [ERROR] Tontaube Flash supports Linux x86_64, Linux arm64 and macOS Apple silicon; this machine is $OS_NAME $ARCH_NAME."
        exit 1
        ;;
esac

require_uv

# Interactive force prompt: --force bypasses; a blank Enter keeps the install.
# --voices (app-driven) is non-interactive: never destructively reinstall.
if (( FORCE )); then
    EFFECTIVE_FORCE=1
elif (( ${#VOICES[@]} > 0 )); then
    EFFECTIVE_FORCE=0
else
    if get_confirmation "Reinstall Tontaube Flash from scratch? (deletes the existing engine dir and weights)" 0; then
        EFFECTIVE_FORCE=1
    else
        EFFECTIVE_FORCE=0
    fi
fi

ENGINE_DIR="$(copyspeech_engine_root)/tontaube-flash"
new_engine_project "$ENGINE_DIR" "$EFFECTIVE_FORCE"

# The verified runtime is Python 3.12 (upstream pins <3.13). uv init wrote the
# host Python as the floor; replace it before uv add.
sed -i.bak 's/^requires-python = .*/requires-python = ">=3.12,<3.13"/' "$ENGINE_DIR/pyproject.toml"
rm -f "$ENGINE_DIR/pyproject.toml.bak"

SCRIPTS_DIR="$ENGINE_DIR/scripts"
VOICES_DIR="$ENGINE_DIR/voices"
OUTPUT_DIR="$ENGINE_DIR/output"
mkdir -p "$SCRIPTS_DIR" "$VOICES_DIR" "$OUTPUT_DIR"

echo ""
log C_YELLOW "  [STEP] engine"
log C_GRAY "  Installing numpy (Python 3.12)..."
uv python install 3.12 >/dev/null 2>&1 || true
if ! invoke_uv add --project "$ENGINE_DIR" --python 3.12 "numpy>=1.26,<3"; then
    log C_RED "  [ERROR] engine (uv add failed)"
    exit 1
fi

# Download and verify the pinned assets. Verified files already on disk are
# kept, so a re-run never re-downloads the weights.
SRC_DIR="$SCRIPT_DIR/tontaube-flash"
log C_GRAY "  Downloading pinned assets (about 670 MB)..."
invoke_uv run --project "$ENGINE_DIR" python "$SRC_DIR/tontaube_assets.py" --engine-dir "$ENGINE_DIR"

DST_WRAPPER="$SCRIPTS_DIR/copyspeech-tontaube-flash.py"
cp -f "$SRC_DIR/copyspeech-tontaube-flash.py" "$DST_WRAPPER"
cp -f "$SRC_DIR/tontaube_assets.py" "$SCRIPTS_DIR/tontaube_assets.py"
log C_GRAY "  Wrapper installed: $DST_WRAPPER"
log C_GREEN "  [DONE] engine"

CHOSEN_VOICE="Marcus"

if (( SMOKE_TEST )); then
    echo ""
    log C_YELLOW "  [STEP] smoke"
    TEST_OUT="$OUTPUT_DIR/test.wav"
    rm -f "$TEST_OUT"
    invoke_uv run --project "$ENGINE_DIR" python "$DST_WRAPPER" \
        --text "Hello from Tontaube Flash." --voice "$CHOSEN_VOICE" --output "$TEST_OUT" --device cpu
    if ! test_audio_file "$TEST_OUT"; then
        log C_RED "  [ERROR] smoke"
        exit 1
    fi
    log C_GREEN "  [DONE] smoke"
fi

PROFILE_JSON='{
  "schema_version": 1,
  "id": "tontaube-flash-local",
  "name": "Tontaube Flash (Local, English)",
  "engine": "local",
  "voice": "'"$CHOSEN_VOICE"'",
  "speed": 1.0,
  "pitch": 1.0,
  "effects": { "enabled": false, "active_effect": "none" },
  "engine_options": {
    "engine": "local",
    "preset": "tontaube-flash",
    "command": "uv",
    "args_template": ["run", "--project", "{engine_dir}/tontaube-flash", "python", "{engine_dir}/tontaube-flash/scripts/copyspeech-tontaube-flash.py", "--text-file", "{input}", "--voice", "{voice}", "--output", "{output}", "--speed", "{speed}"]
  }
}'

write_engine_manifest "$ENGINE_DIR" Marcus

echo ""
log C_GREEN "  Tontaube Flash installed at: $ENGINE_DIR"
log C_GRAY "  License: Apache-2.0 (code and weights). Keep the NOTICE files."
log C_GRAY "  Voice note: never use the voice to impersonate people or to mislead;"
log C_GRAY "  disclose synthetic speech where it could pass for a recording."
write_profile_snippet "$PROFILE_JSON"

# Optional CUDA engine, after the CPU install is complete and recorded. A
# failure here exits non-zero and says so; it never hides behind the CPU.
if (( CUDA )); then
    echo ""
    log C_YELLOW "  [STEP] cuda"
    CUDA_OK=0
    if ! command -v nvidia-smi >/dev/null 2>&1; then
        log C_YELLOW "  nvidia-smi not found: an NVIDIA GPU and driver are required."
    fi
    if ! command -v cc >/dev/null 2>&1 && ! command -v gcc >/dev/null 2>&1; then
        log C_YELLOW "  No C compiler found: Triton compiles its launcher with gcc (sudo apt install build-essential)."
    fi
    # PyPI torch 2.9.1 on Linux is the CUDA build and brings Triton and the
    # nvidia-* runtime wheels itself; no custom index is needed.
    log C_GRAY "  Installing PyTorch 2.9.1, safetensors (about 3 GB)..."
    if invoke_uv add --project "$ENGINE_DIR" --python 3.12 "torch==2.9.1" "safetensors==0.8.0" \
        && log C_GRAY "  Downloading CUDA weights (about 700 MB)..." \
        && invoke_uv run --project "$ENGINE_DIR" python "$SRC_DIR/tontaube_assets.py" --engine-dir "$ENGINE_DIR" --gpu \
        && log C_GRAY "  Compiling kernels on first load takes about a minute..." \
        && test_cuda_synthesis "$ENGINE_DIR" "$DST_WRAPPER" "$CHOSEN_VOICE"; then
        CUDA_OK=1
    fi
    if (( ! CUDA_OK )); then
        log C_RED "  CUDA setup FAILED. The CPU engine is installed and works."
        log C_RED "  The CUDA engine has no CPU fallback; fix the GPU runtime and re-run with --cuda."
        exit 1
    fi
    log C_GREEN "  [DONE] cuda"
fi
