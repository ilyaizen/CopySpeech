#!/usr/bin/env bash
#
# Unified primary CopySpeech engine installer (uv, Kale, tiny-voca).
#
# Installs uv automatically when missing and installs CopySpeech's primary local
# engines (kale, tiny-voca). Secondary engines (kitten, kokoro, piper, pocket,
# qwen, tontaube-flash, neutts) live in install-extra-engines.sh and are
# delegated automatically when passed to --engine.

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=lib/copyspeech-engine-install.sh
source "$SCRIPT_DIR/lib/copyspeech-engine-install.sh"

ENGINE=""
FORCE=0
CUDA=0
SMOKE_TEST=0
SKIP_MODEL_DOWNLOAD=0
SKIP_VOICE_DOWNLOAD=0
VOICES=()

usage() {
    echo "Usage: ./scripts/install-engine.sh [--engine <uv|kale|tiny-voca|kitten|kokoro|piper|pocket|qwen|tontaube-flash|neutts>] [--force] [--cuda] [--smoke-test] [--voices <id> [<id>...]]"
}

while (( $# > 0 )); do
    case "$1" in
        --engine) ENGINE="${2:?}"; shift 2 ;;
        --engine=*) ENGINE="${1#*=}"; shift ;;
        --force) FORCE=1; shift ;;
        --cuda) CUDA=1; shift ;;
        --smoke-test) SMOKE_TEST=1; shift ;;
        --skip-model-download) SKIP_MODEL_DOWNLOAD=1; shift ;;
        --skip-voice-download) SKIP_VOICE_DOWNLOAD=1; shift ;;
        --voices)
            shift
            while (( $# > 0 )) && [[ "$1" != --* ]]; do
                VOICES+=("$1")
                shift
            done
            ;;
        -h|--help) usage; exit 0 ;;
        *) echo "Unknown option: $1" >&2; usage >&2; exit 2 ;;
    esac
done

select_primary_engine() {
    if is_noninteractive; then
        printf '%s\n' "tiny-voca"
        return 0
    fi
    echo "" >&2
    log C_CYAN "  Choose a CopySpeech installer:" >&2
    echo "     1. tiny-voca  - tiny-voca (~27 MB, 2 voices, CPU)" >&2
    echo "     2. kale       - Kale TTS (~29 MB, 10 voices, CPU)" >&2
    echo "     3. uv         - Install or verify uv only" >&2
    echo "     4. extra      - Other local engines (kitten, kokoro, piper, pocket, qwen, tontaube-flash, neutts)" >&2
    local pick=""
    while true; do
        read -r -p "  Pick an option [1-4, default 1] " pick
        case "${pick//[[:space:]]/}" in
            ""|1) printf '%s\n' "tiny-voca"; return 0 ;;
            2) printf '%s\n' "kale"; return 0 ;;
            3) printf '%s\n' "uv"; return 0 ;;
            4) printf '%s\n' "extra"; return 0 ;;
            *) log C_RED "  Invalid choice; try again." >&2 ;;
        esac
    done
}

sha256_file() {
    local path=$1
    if command -v sha256sum >/dev/null 2>&1; then
        sha256sum "$path" | awk '{print $1}'
    else
        shasum -a 256 "$path" | awk '{print $1}'
    fi
}

# Copy the shared wrapper helper before the wrapper that imports it. Exit on
# failure so the installed wrapper is not replaced without its helper.
copy_wrapper_common() {
    local scripts_dir=$1
    local dst="$scripts_dir/copyspeech_wrapper_common.py"
    if ! cp -f "$SCRIPT_DIR/lib/copyspeech_wrapper_common.py" "$dst"; then
        log C_RED "  [ERROR] helper copy failed: $dst"
        exit 1
    fi
    log C_GRAY "  Helper installed: $dst"
}

install_kale() {
    write_engine_banner "kale-tts-1-nano Installer"
    ensure_uv 0

    local effective_force=0
    if (( FORCE )); then
        effective_force=1
    elif (( ${#VOICES[@]} == 0 )); then
        if get_confirmation "Reinstall kale from scratch? (deletes the existing engine dir)" 0; then
            effective_force=1
        fi
    fi

    local engine_dir
    engine_dir="$(copyspeech_engine_root)/kale"
    new_engine_project "$engine_dir" "$effective_force" "3.12"
    set_engine_python_pin "$engine_dir" "3.12" ">=3.12,<3.14"

    local model_sha256="4d5269974de4fba7a66f947608a9a5381b4e39c1a8a6073df6001ab7e7f76288"
    local scripts_dir="$engine_dir/scripts"
    local voices_dir="$engine_dir/voices"
    local output_dir="$engine_dir/output"
    local weights_dir="$engine_dir/weights"
    local frontend_dir="$engine_dir/frontend"
    mkdir -p "$scripts_dir" "$voices_dir" "$output_dir"

    echo ""
    log C_YELLOW "  [STEP] engine"
    log C_GRAY "  Installing ONNX Runtime, numpy, quickjs (Python 3.12)..."
    if ! invoke_uv add --project "$engine_dir" --python 3.12 \
        "onnxruntime==1.23.2; sys_platform == 'darwin' and platform_machine == 'x86_64'" \
        "onnxruntime; sys_platform != 'darwin' or platform_machine != 'x86_64'" \
        "numpy" "quickjs" "huggingface-hub>=0.34,<2"; then
        log C_RED "  [ERROR] engine (uv add failed)"
        exit 1
    fi

    log C_GRAY "  Downloading weights and G2P data (about 29 MB)..."
    invoke_uv run --project "$engine_dir" python "$SCRIPT_DIR/engines/fetch-kale-weights.py" --dest "$weights_dir"
    local model="$weights_dir/kale-tts-1-nano.onnx"
    if [[ ! -f "$model" ]]; then
        log C_RED "  [ERROR] kale model missing after download: $model"
        exit 1
    fi
    local actual_sha
    actual_sha="$(sha256_file "$model")"
    if [[ "$actual_sha" != "$model_sha256" ]]; then
        log C_RED "  [ERROR] kale model sha256 mismatch: got $actual_sha, expected $model_sha256"
        exit 1
    fi
    log C_GRAY "  Model sha256 verified."

    mv -f "$weights_dir/python/kale_tts.py" "$scripts_dir/kale_tts.py"
    mv -f "$weights_dir/python/kale_frontend.js" "$scripts_dir/kale_frontend.js"
    rm -rf "$weights_dir/python"
    rm -rf "$frontend_dir"
    mv -f "$weights_dir/frontend" "$frontend_dir"
    if [[ ! -f "$frontend_dir/words/g2p.bin" ]]; then
        log C_RED "  [ERROR] kale front-end data missing after download: $frontend_dir/words"
        exit 1
    fi

    copy_wrapper_common "$scripts_dir"
    local dst_wrapper="$scripts_dir/copyspeech-kale.py"
    cp -f "$SCRIPT_DIR/engines/copyspeech-kale.py" "$dst_wrapper"
    log C_GRAY "  Wrapper installed: $dst_wrapper"
    log C_GREEN "  [DONE] engine"

    local kale_ids=(Kenzie Simone Amy Frankie Darlene Owen Toby Jack Earl Magnus)
    local chosen_voice="Kenzie"
    if (( ${#VOICES[@]} > 0 )); then
        local id
        for id in "${kale_ids[@]}"; do
            if [[ "${VOICES[0]}" == "$id" ]]; then
                chosen_voice="${VOICES[0]}"
                break
            fi
        done
    fi

    if (( SMOKE_TEST )); then
        echo ""
        log C_YELLOW "  [STEP] smoke"
        local test_out="$output_dir/test.wav"
        invoke_uv run --project "$engine_dir" python "$dst_wrapper" \
            --text "Hello from kale." --voice "$chosen_voice" --output "$test_out"
        if ! test_audio_file "$test_out"; then
            log C_RED "  [ERROR] smoke"
            exit 1
        fi
        log C_GREEN "  [DONE] smoke"
    fi

    local profile_json='{
  "schema_version": 1,
  "id": "kale-local",
  "name": "kale (Local, English)",
  "engine": "local",
  "voice": "'"$chosen_voice"'",
  "speed": 1.0,
  "pitch": 1.0,
  "effects": { "enabled": false, "active_effect": "none" },
  "engine_options": {
    "engine": "local",
    "preset": "kale",
    "command": "uv",
    "args_template": ["run", "--project", "{engine_dir}/kale", "python", "{engine_dir}/kale/scripts/copyspeech-kale.py", "--text-file", "{input}", "--voice", "{voice}", "--output", "{output}", "--speed", "{speed}"]
  }
}'
    write_engine_manifest "$engine_dir" "${kale_ids[@]}"
    echo ""
    log C_GREEN "  kale-tts-1-nano installed at: $engine_dir"
    log C_GRAY "  Voice note (Maya-1 use policy): the voices are synthetic designs;"
    log C_GRAY "  never present their output as a recording of a human being."
    write_profile_snippet "$profile_json"
}

install_tiny_voca() {
    write_engine_banner "tiny-voca Installer"
    ensure_uv 0

    local effective_force=0
    if (( FORCE )); then
        effective_force=1
    elif (( ${#VOICES[@]} == 0 )); then
        if get_confirmation "Reinstall tiny-voca from scratch? (deletes the existing engine dir)" 0; then
            effective_force=1
        fi
    fi

    local engine_dir
    engine_dir="$(copyspeech_engine_root)/tiny-voca"
    new_engine_project "$engine_dir" "$effective_force" "3.12"
    set_engine_python_pin "$engine_dir" "3.12" ">=3.12,<3.14"

    local dizione_pkg="dizione @ https://github.com/n4ze3m/dizione/archive/8cd889e4de7be6bd1dd2e6891344a0729fa14dd4.zip"
    local model_sha256="fe6d918791a15b82e37465981d7f27a070e46b46635e5a3482fc8dff87a1ae46"
    local scripts_dir="$engine_dir/scripts"
    local voices_dir="$engine_dir/voices"
    local output_dir="$engine_dir/output"
    local weights_dir="$engine_dir/weights"
    mkdir -p "$scripts_dir" "$voices_dir" "$output_dir" "$weights_dir"

    echo ""
    log C_YELLOW "  [STEP] engine"
    log C_GRAY "  Installing ONNX Runtime, numpy, soundfile, dizione (Python 3.12)..."
    if ! invoke_uv add --project "$engine_dir" --python 3.12 \
        "onnxruntime==1.23.2; sys_platform == 'darwin' and platform_machine == 'x86_64'" \
        "onnxruntime; sys_platform != 'darwin' or platform_machine != 'x86_64'" \
        "numpy" "soundfile" "huggingface-hub>=0.34,<2" "$dizione_pkg"; then
        log C_RED "  [ERROR] engine (uv add failed)"
        exit 1
    fi

    log C_GRAY "  Downloading weights (about 27 MB)..."
    invoke_uv run --project "$engine_dir" python "$SCRIPT_DIR/engines/fetch-tiny-voca-weights.py" --dest "$weights_dir"

    local model="$weights_dir/onnx/model.onnx"
    if [[ ! -f "$model" ]]; then
        log C_RED "  [ERROR] tiny-voca model missing after download: $model"
        exit 1
    fi
    local actual_sha
    actual_sha="$(sha256_file "$model")"
    if [[ "$actual_sha" != "$model_sha256" ]]; then
        log C_RED "  [ERROR] tiny-voca model sha256 mismatch: got $actual_sha, expected $model_sha256"
        exit 1
    fi
    log C_GRAY "  Model sha256 verified."

    copy_wrapper_common "$scripts_dir"
    local dst_wrapper="$scripts_dir/copyspeech-tiny-voca.py"
    cp -f "$SCRIPT_DIR/engines/copyspeech-tiny-voca.py" "$dst_wrapper"
    log C_GRAY "  Wrapper installed: $dst_wrapper"
    log C_GREEN "  [DONE] engine"

    local tiny_ids=(F2 M2)
    local chosen_voice="M2"
    if (( ${#VOICES[@]} > 0 )) && [[ "${VOICES[0]}" == "F2" || "${VOICES[0]}" == "M2" ]]; then
        chosen_voice="${VOICES[0]}"
    fi

    if (( SMOKE_TEST )); then
        echo ""
        log C_YELLOW "  [STEP] smoke"
        local test_out="$output_dir/test.wav"
        invoke_uv run --project "$engine_dir" python "$dst_wrapper" \
            --text "Hello from tiny voca." --voice "$chosen_voice" --output "$test_out"
        if ! test_audio_file "$test_out"; then
            log C_RED "  [ERROR] smoke"
            exit 1
        fi
        log C_GREEN "  [DONE] smoke"
    fi

    local profile_json='{
  "schema_version": 1,
  "id": "tiny-voca-local",
  "name": "tiny-voca (Local, English)",
  "engine": "local",
  "voice": "'"$chosen_voice"'",
  "speed": 1.0,
  "pitch": 1.0,
  "effects": { "enabled": false, "active_effect": "none" },
  "engine_options": {
    "engine": "local",
    "preset": "tiny-voca",
    "command": "uv",
    "args_template": ["run", "--project", "{engine_dir}/tiny-voca", "python", "{engine_dir}/tiny-voca/scripts/copyspeech-tiny-voca.py", "--text-file", "{input}", "--voice", "{voice}", "--output", "{output}", "--speed", "{speed}"]
  }
}'
    write_engine_manifest "$engine_dir" "${tiny_ids[@]}"
    echo ""
    log C_GREEN "  tiny-voca installed at: $engine_dir"
    write_profile_snippet "$profile_json"
}

if [[ -z "$ENGINE" ]]; then
    ENGINE="$(select_primary_engine)"
fi

case "$ENGINE" in
    uv)
        write_engine_banner "uv Installer for CopySpeech"
        ensure_uv "$FORCE"
        ;;
    kale)
        install_kale
        ;;
    tiny-voca)
        install_tiny_voca
        ;;
    extra|kitten|kokoro|piper|pocket|qwen|tontaube-flash|neutts)
        EXTRA_ARGS=()
        if [[ "$ENGINE" != "extra" ]]; then
            EXTRA_ARGS+=(--engine "$ENGINE")
        fi
        (( FORCE )) && EXTRA_ARGS+=(--force)
        (( CUDA )) && EXTRA_ARGS+=(--cuda)
        (( SMOKE_TEST )) && EXTRA_ARGS+=(--smoke-test)
        (( SKIP_MODEL_DOWNLOAD )) && EXTRA_ARGS+=(--skip-model-download)
        (( SKIP_VOICE_DOWNLOAD )) && EXTRA_ARGS+=(--skip-voice-download)
        if (( ${#VOICES[@]} > 0 )); then
            EXTRA_ARGS+=(--voices "${VOICES[@]}")
        fi
        exec bash "$SCRIPT_DIR/install-extra-engines.sh" "${EXTRA_ARGS[@]}"
        ;;
    *)
        echo "Unknown engine: $ENGINE" >&2
        usage >&2
        exit 2
        ;;
esac
