#!/usr/bin/env bash
#
# Consolidated installer for secondary local CopySpeech TTS engines (Linux/macOS).
# Holds kitten, kokoro, piper, pocket, qwen, tontaube-flash and neutts in one file.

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
    echo "Usage: ./scripts/install-extra-engines.sh [--engine <kitten|kokoro|piper|pocket|qwen|tontaube-flash|neutts>] [--force] [--cuda] [--smoke-test] [--skip-model-download] [--skip-voice-download] [--voices <id> [<id>...]]"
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

select_extra_engine() {
    if is_noninteractive; then
        echo "Engine name is required in non-interactive mode." >&2
        exit 2
    fi
    echo "" >&2
    log C_CYAN "  Choose an extra local engine:" >&2
    echo "     1. kitten          - Kitten TTS (28-82 MB, CPU/GPU)" >&2
    echo "     2. kokoro          - Kokoro TTS (~353 MB, CPU/GPU)" >&2
    echo "     3. piper           - Piper TTS (~63 MB/voice)" >&2
    echo "     4. pocket          - Kyutai Pocket TTS (CPU/GPU)" >&2
    echo "     5. qwen            - Qwen3-TTS (~2.5-4.5 GB, multilingual)" >&2
    echo "     6. tontaube-flash  - Tontaube Flash (~670 MB, CPU/GPU)" >&2
    echo "     7. neutts          - NeuTTS Mini 1 (~79 MB, 2 voices, CPU, gated)" >&2
    local pick=""
    while true; do
        read -r -p "  Pick an engine [1-7] " pick
        case "${pick//[[:space:]]/}" in
            1) printf '%s\n' "kitten"; return 0 ;;
            2) printf '%s\n' "kokoro"; return 0 ;;
            3) printf '%s\n' "piper"; return 0 ;;
            4) printf '%s\n' "pocket"; return 0 ;;
            5) printf '%s\n' "qwen"; return 0 ;;
            6) printf '%s\n' "tontaube-flash"; return 0 ;;
            7) printf '%s\n' "neutts"; return 0 ;;
            *) log C_RED "  Invalid choice; try again." >&2 ;;
        esac
    done
}

effective_force_for() {
    local label=$1
    if (( FORCE )); then
        return 0
    elif (( ${#VOICES[@]} > 0 )); then
        return 1
    else
        get_confirmation "Reinstall $label from scratch? (deletes the existing engine dir)" 0
        return $?
    fi
}

fetch_to() {
    local url=$1
    local dest=$2
    if [[ -f "$dest" ]]; then
        return 0
    fi
    local partial="$dest.download"
    if ! curl -fsSL --retry 3 -o "$partial" "$url"; then
        rm -f "$partial"
        return 1
    fi
    mv -f "$partial" "$dest"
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

install_kitten() {
    write_engine_banner "Kitten TTS Installer"
    ensure_uv 0
    local ef=0; effective_force_for "KittenTTS" && ef=1 || true
    local engine_dir="$(copyspeech_engine_root)/kitten"
    new_engine_project "$engine_dir" "$ef"

    local wheel_url="https://github.com/KittenML/KittenTTS/releases/download/0.8.1/kittentts-0.8.1-py3-none-any.whl"
    echo ""
    log C_YELLOW "  [STEP] engine"
    log C_GRAY "  Installing KittenTTS + soundfile..."
    invoke_uv add --project "$engine_dir" "$wheel_url" "soundfile"

    local scripts_dir="$engine_dir/scripts" voices_dir="$engine_dir/voices" output_dir="$engine_dir/output"
    mkdir -p "$scripts_dir" "$voices_dir" "$output_dir"
    copy_wrapper_common "$scripts_dir"
    local dst_wrapper="$scripts_dir/copyspeech-kitten.py"
    cp -f "$SCRIPT_DIR/engines/copyspeech-kitten.py" "$dst_wrapper"
    log C_GRAY "  Wrapper installed: $dst_wrapper"
    log C_GREEN "  [DONE] engine"

    local kitten_ids=(Rosie Bella Luna Kiki Jasper Bruno Hugo Leo)
    local chosen_voice=""
    if (( ${#VOICES[@]} > 0 )); then
        chosen_voice="${VOICES[0]}"
    else
        chosen_voice="$(select_voice_from_menu "Pick a default KittenTTS voice" "Rosie" \
            "Rosie" "Rosie (female)" "Bella" "Bella (female)" "Luna" "Luna (female)" "Kiki" "Kiki (female)" \
            "Jasper" "Jasper (male)" "Bruno" "Bruno (male)" "Hugo" "Hugo (male)" "Leo" "Leo (male)")"
    fi

    if (( CUDA )); then
        echo ""
        if add_cuda_runtime "$engine_dir" onnx; then
            test_cuda_synthesis "$engine_dir" "$dst_wrapper" "$chosen_voice" || true
        fi
    fi

    if (( SMOKE_TEST )); then
        echo ""
        log C_YELLOW "  Running smoke test (first run downloads the model)..."
        local test_out="$output_dir/test.wav"
        invoke_uv run --project "$engine_dir" python "$dst_wrapper" --text "Hello from Kitten TTS" --voice "$chosen_voice" --output "$test_out"
        test_audio_file "$test_out" || exit 1
    fi

    local profile_json='{
  "schema_version": 1,
  "id": "kitten-local",
  "name": "Kitten TTS (Local)",
  "engine": "local",
  "voice": "'"$chosen_voice"'",
  "speed": 1.0,
  "pitch": 1.0,
  "effects": { "enabled": false, "active_effect": "none" },
  "engine_options": {
    "engine": "local",
    "preset": "kitten-tts",
    "command": "uv",
    "args_template": ["run", "--project", "{engine_dir}/kitten", "python", "{engine_dir}/kitten/scripts/copyspeech-kitten.py", "--text-file", "{input}", "--voice", "{voice}", "--output", "{output}", "--model", "{model}", "--speed", "{speed}"]
  }
}'
    write_engine_manifest "$engine_dir" "${kitten_ids[@]}"
    echo ""
    log C_GREEN "  Kitten TTS installed at: $engine_dir"
    write_profile_snippet "$profile_json"
}

install_kokoro() {
    write_engine_banner "Kokoro TTS Installer"
    ensure_uv 0
    local ef=0; effective_force_for "Kokoro" && ef=1 || true
    local engine_dir="$(copyspeech_engine_root)/kokoro"
    local models_dir="$engine_dir/models"
    local stash=""
    if (( ef )) && [[ -e "$models_dir" ]]; then
        stash="$(mktemp -d)/kokoro-models"
        mv "$models_dir" "$stash"
    fi
    new_engine_project "$engine_dir" "$ef"
    if [[ -n "$stash" ]]; then
        mv "$stash" "$models_dir"
        log C_GRAY "  Kept existing model files (no re-download)."
    fi

    echo ""
    log C_YELLOW "  [STEP] engine"
    local engine_ok=1
    log C_GRAY "  Installing Kokoro and its English caption frontend..."
    if ! invoke_uv add --project "$engine_dir" "kokoro-onnx==0.6.1" "misaki[en]==0.9.4" \
        "en-core-web-sm @ https://github.com/explosion/spacy-models/releases/download/en_core_web_sm-3.8.0/en_core_web_sm-3.8.0-py3-none-any.whl"; then
        log C_RED "  [ERROR] engine (uv add failed)"
        engine_ok=0
    fi

    local scripts_dir="$engine_dir/scripts" output_dir="$engine_dir/output"
    mkdir -p "$scripts_dir" "$output_dir" "$models_dir"
    copy_wrapper_common "$scripts_dir"
    local dst_wrapper="$scripts_dir/copyspeech-kokoro.py"
    cp -f "$SCRIPT_DIR/engines/copyspeech-kokoro.py" "$dst_wrapper"
    log C_GRAY "  Wrapper installed: $dst_wrapper"
    (( engine_ok )) && log C_GREEN "  [DONE] engine"

    local model_file="$models_dir/kokoro-v1.0-duration.onnx"
    local voices_file="$models_dir/voices-v1.0.bin"
    local voices_url="https://github.com/nazdridoy/kokoro-tts/releases/download/v1.0.0/voices-v1.0.bin"

    if (( ! SKIP_MODEL_DOWNLOAD )); then
        log C_YELLOW "  [STEP] model"
        local model_ok=1
        if [[ -f "$voices_file" ]]; then
            log C_GREEN "  Already present: $voices_file"
        else
            log C_YELLOW "  Downloading voices-v1.0.bin (~25 MB)..."
            if ! curl -fsSL --retry 3 -o "$voices_file" "$voices_url"; then
                rm -f "$voices_file"
                log C_RED "  WARNING: download failed"
                model_ok=0
            fi
        fi
        if (( engine_ok )) && [[ ! -f "$model_file" ]]; then
            local export_dir="$models_dir/native-export"
            mkdir -p "$export_dir"
            local export_script="$export_dir/export.py" export_config="$export_dir/config.json"
            local checkpoint="$export_dir/kokoro-v1_0.pth" pending_model="$export_dir/kokoro-v1.0-duration.onnx"
            local checkpoint_base="https://huggingface.co/hexgrad/Kokoro-82M/resolve/f3ff3571791e39611d31c381e3a41a3af07b4987"
            local export_ok=1
            if fetch_to "https://raw.githubusercontent.com/thewh1teagle/kokoro-onnx/3596b26764286a7de9d90c363e988d50578918e5/scripts/export.py" "$export_script" \
                && fetch_to "$checkpoint_base/config.json" "$export_config" \
                && fetch_to "$checkpoint_base/kokoro-v1_0.pth" "$checkpoint"; then
                if invoke_uv run --no-project --python 3.12 \
                    --with "onnx==1.22.0" --with "onnxscript==0.7.2" \
                    --with "onnxruntime==1.29.0" --with "torch==2.14.0" \
                    --with "transformers==5.17.0" \
                    "$export_script" --config "$export_config" --checkpoint "$checkpoint" --output "$pending_model"; then
                    mv -f "$pending_model" "$model_file"
                else
                    export_ok=0
                fi
            else
                export_ok=0
            fi
            if (( ! export_ok )); then
                log C_RED "  [ERROR] native caption model export"
                model_ok=0
            fi
        fi
        if (( model_ok )) && [[ -f "$model_file" && -f "$voices_file" ]]; then
            log C_GREEN "  [DONE] model"
        else
            log C_RED "  [ERROR] model (one or more files missing)"
        fi
    fi

    local kokoro_ids=(af_heart af_bella af_nicole af_sarah am_adam am_michael bf_emma bm_george)
    local chosen_voice=""
    if (( ${#VOICES[@]} > 0 )); then
        chosen_voice="${VOICES[0]}"
    else
        chosen_voice="$(select_voice_from_menu "Pick a default Kokoro voice" "af_heart" \
            "af_heart" "Heart (American female, flagship)" "af_bella" "Bella (American female)" \
            "af_nicole" "Nicole (American female)" "af_sarah" "Sarah (American female)" \
            "am_adam" "Adam (American male)" "am_michael" "Michael (American male)" \
            "bf_emma" "Emma (British female)" "bm_george" "George (British male)")"
    fi

    local kokoro_ok=0
    if (( engine_ok )) && [[ -f "$model_file" && -f "$voices_file" ]]; then
        kokoro_ok=1
    fi

    if (( CUDA && kokoro_ok )); then
        echo ""
        if add_cuda_runtime "$engine_dir" onnx; then
            test_cuda_synthesis "$engine_dir" "$dst_wrapper" "$chosen_voice" || true
        fi
    fi

    if (( SMOKE_TEST && kokoro_ok )); then
        echo ""
        log C_YELLOW "  [STEP] smoke"
        local test_out="$output_dir/test.wav"
        invoke_uv run --project "$engine_dir" python "$dst_wrapper" --text "Hello from Kokoro" --voice "$chosen_voice" --output "$test_out"
        test_audio_file "$test_out" || exit 1
        log C_GREEN "  [DONE] smoke"
    fi

    local profile_json='{
  "schema_version": 1,
  "id": "kokoro-local",
  "name": "Kokoro (Local)",
  "engine": "kokoro",
  "voice": "'"$chosen_voice"'",
  "speed": 1.0,
  "pitch": 1.0,
  "effects": { "enabled": false, "active_effect": "none" },
  "engine_options": { "engine": "kokoro", "cuda": false }
}'
    if (( kokoro_ok )); then
        write_engine_manifest "$engine_dir" "${kokoro_ids[@]}"
        echo ""
        log C_GREEN "  Kokoro installed at: $engine_dir"
        write_profile_snippet "$profile_json"
    else
        log C_RED "  [ERROR] engine (kokoro-onnx or model files missing - re-run without --skip-model-download)"
        exit 1
    fi
}

install_piper() {
    write_engine_banner "Piper TTS Installer"
    ensure_uv 0
    local ef=0; effective_force_for "Piper" && ef=1 || true
    local engine_dir="$(copyspeech_engine_root)/piper"
    new_engine_project "$engine_dir" "$ef"

    echo ""
    log C_GRAY "  Installing Piper..."
    invoke_uv add --project "$engine_dir" "piper-tts[alignment]==1.8.0"

    local scripts_dir="$engine_dir/scripts" voices_dir="$engine_dir/voices" output_dir="$engine_dir/output"
    mkdir -p "$scripts_dir" "$voices_dir" "$output_dir"
    copy_wrapper_common "$scripts_dir"
    local dst_wrapper="$scripts_dir/copyspeech-piper.py"
    cp -f "$SCRIPT_DIR/engines/copyspeech-piper.py" "$dst_wrapper"
    log C_GRAY "  Wrapper installed: $dst_wrapper"

    local voice_base_url="https://huggingface.co/rhasspy/piper-voices/resolve/v1.0.0/en/en_US"
    shopt -s nullglob
    local existing_model="" f
    for f in "$voices_dir"/*.onnx; do
        existing_model="$f"
        break
    done
    shopt -u nullglob

    local wanted_voices=()
    if (( ${#VOICES[@]} > 0 )); then
        wanted_voices=("${VOICES[@]}")
    elif (( SKIP_VOICE_DOWNLOAD )) && [[ -n "$existing_model" ]]; then
        wanted_voices=("$(basename "${existing_model%.onnx}")")
    else
        wanted_voices=("$(select_voice_from_menu "Pick an English Piper voice" "en_US-amy-medium" \
            "en_US-amy-medium" "Amy (female, medium)" "en_US-lessac-medium" "Lessac (female, medium)" \
            "en_US-ryan-medium" "Ryan (male, medium)" "en_US-joe-medium" "Joe (male, medium)" \
            "en_US-libritts-medium" "LibriTTS (mixed, medium)")")
    fi
    local chosen_voice="${wanted_voices[0]}"

    local voice_failures=0 v
    for v in "${wanted_voices[@]}"; do
        local model_path="$voices_dir/$v.onnx" config_path="$voices_dir/$v.onnx.json"
        if [[ -f "$model_path" && -f "$config_path" ]]; then
            log C_GREEN "  [DONE] voice:$v (already present)"
            continue
        fi
        if (( SKIP_VOICE_DOWNLOAD )); then
            log C_RED "  [ERROR] voice:$v (skipped, --skip-voice-download)"
            voice_failures=$((voice_failures + 1))
            continue
        fi
        log C_YELLOW "  [STEP] voice:$v"
        IFS='-' read -r -a parts <<< "$v"
        if (( ${#parts[@]} >= 3 )); then
            local voice_name="${parts[1]}" quality="${parts[2]}"
            local onnx_url="$voice_base_url/$voice_name/$quality/$v.onnx"
            local json_url="$voice_base_url/$voice_name/$quality/$v.onnx.json"
            local dl_ok=1
            [[ ! -f "$model_path" ]] && { curl -fsSL --retry 3 -o "$model_path" "$onnx_url" || dl_ok=0; }
            (( dl_ok )) && [[ ! -f "$config_path" ]] && { curl -fsSL --retry 3 -o "$config_path" "$json_url" || dl_ok=0; }
            if (( dl_ok )); then
                log C_GREEN "  [DONE] voice:$v"
            else
                rm -f "$model_path" "$config_path"
                log C_RED "  [ERROR] voice:$v : download failed ($onnx_url)"
                voice_failures=$((voice_failures + 1))
            fi
        else
            log C_RED "  [ERROR] voice:$v (unrecognized id shape)"
            voice_failures=$((voice_failures + 1))
        fi
    done

    if (( CUDA )); then
        echo ""
        if add_cuda_runtime "$engine_dir" onnx; then
            test_cuda_synthesis "$engine_dir" "$dst_wrapper" "$chosen_voice" || true
        fi
    fi

    if (( SMOKE_TEST )); then
        local smoke_model="$voices_dir/$chosen_voice.onnx"
        if [[ -f "$smoke_model" ]]; then
            local test_out="$output_dir/test.wav"
            invoke_uv run --project "$engine_dir" python "$dst_wrapper" --text "Hello from Piper" --voice "$chosen_voice" --output "$test_out"
            test_audio_file "$test_out" || exit 1
        fi
    fi

    local installed_voices=()
    shopt -s nullglob
    for f in "$voices_dir"/*.onnx; do
        installed_voices+=("$(basename "${f%.onnx}")")
    done
    shopt -u nullglob
    write_engine_manifest "$engine_dir" "${installed_voices[@]}"

    if (( voice_failures > 0 )); then
        log C_RED "  [ERROR] engine ($voice_failures voice download(s) failed)"
        exit 1
    fi
    local profile_json='{
  "schema_version": 1,
  "id": "piper-local",
  "name": "Piper (Local)",
  "engine": "piper",
  "voice": "'"$chosen_voice"'",
  "speed": 1.0,
  "pitch": 1.0,
  "effects": { "enabled": false, "active_effect": "none" },
  "engine_options": { "engine": "piper", "cuda": false }
}'
    log C_GREEN "  [DONE] engine"
    log C_GREEN "  Piper installed at: $engine_dir"
    write_profile_snippet "$profile_json"
}

install_pocket() {
    write_engine_banner "Pocket TTS Installer"
    ensure_uv 0
    local ef=0; effective_force_for "Pocket" && ef=1 || true
    local engine_dir="$(copyspeech_engine_root)/pocket"
    new_engine_project "$engine_dir" "$ef"

    echo ""
    log C_YELLOW "  [STEP] engine"
    log C_GRAY "  Installing pocket-tts..."
    invoke_uv add --project "$engine_dir" "pocket-tts"

    local scripts_dir="$engine_dir/scripts" output_dir="$engine_dir/output"
    mkdir -p "$scripts_dir" "$output_dir"
    copy_wrapper_common "$scripts_dir"
    local dst_wrapper="$scripts_dir/copyspeech-pocket.py"
    cp -f "$SCRIPT_DIR/engines/copyspeech-pocket.py" "$dst_wrapper"
    log C_GRAY "  Wrapper installed: $dst_wrapper"
    log C_GREEN "  [DONE] engine"

    local pocket_ids=(alba anna eve jane mary charles george michael paul estelle lola giovanni juergen rafael)
    local chosen_voice=""
    if (( ${#VOICES[@]} > 0 )); then
        chosen_voice="${VOICES[0]}"
    else
        chosen_voice="$(select_voice_from_menu "Pick a default Pocket voice" "alba" \
            "alba" "Alba (English, female)" "anna" "Anna (English, female)" "eve" "Eve (English, female)" \
            "jane" "Jane (English, female)" "mary" "Mary (English, female)" "charles" "Charles (English, male)" \
            "george" "George (English, male)" "michael" "Michael (English, male)" "paul" "Paul (English, male)" \
            "estelle" "Estelle (French, female)" "lola" "Lola (Spanish, female)" "giovanni" "Giovanni (Italian, male)" \
            "juergen" "Juergen (German, male)" "rafael" "Rafael (Portuguese, male)")"
    fi

    if (( CUDA )); then
        echo ""
        if add_cuda_runtime "$engine_dir" torch; then
            test_cuda_synthesis "$engine_dir" "$dst_wrapper" "$chosen_voice" || true
        fi
    fi

    if (( SMOKE_TEST )); then
        echo ""
        log C_YELLOW "  [STEP] smoke"
        local test_out="$output_dir/test.wav"
        invoke_uv run --project "$engine_dir" python "$dst_wrapper" --text "Hello from Pocket TTS" --voice "$chosen_voice" --output "$test_out"
        test_audio_file "$test_out" || exit 1
        log C_GREEN "  [DONE] smoke"
    fi

    local profile_json='{
  "schema_version": 1,
  "id": "pocket-local",
  "name": "Pocket (Local)",
  "engine": "pocket",
  "voice": "'"$chosen_voice"'",
  "speed": 1.0,
  "pitch": 1.0,
  "effects": { "enabled": false, "active_effect": "none" },
  "engine_options": { "engine": "pocket", "cuda": false }
}'
    write_engine_manifest "$engine_dir" "${pocket_ids[@]}"
    echo ""
    log C_GREEN "  Pocket TTS installed at: $engine_dir"
    write_profile_snippet "$profile_json"
}

install_qwen() {
    write_engine_banner "Qwen3-TTS Installer"
    ensure_uv 0
    local ef=0; effective_force_for "Qwen3-TTS" && ef=1 || true
    local engine_dir="$(copyspeech_engine_root)/qwen"
    new_engine_project "$engine_dir" "$ef"

    echo ""
    log C_YELLOW "  [STEP] engine"
    log C_GRAY "  Installing qwen-tts + soundfile..."
    invoke_uv add --project "$engine_dir" "qwen-tts" "soundfile"

    local scripts_dir="$engine_dir/scripts" output_dir="$engine_dir/output"
    mkdir -p "$scripts_dir" "$output_dir"
    copy_wrapper_common "$scripts_dir"
    local dst_wrapper="$scripts_dir/copyspeech-qwen.py"
    cp -f "$SCRIPT_DIR/engines/copyspeech-qwen.py" "$dst_wrapper"
    log C_GRAY "  Wrapper installed: $dst_wrapper"
    log C_GREEN "  [DONE] engine"

    local qwen_ids=(Aiden Ryan Vivian Serena Uncle_Fu Dylan Eric Ono_Anna Sohee)
    local chosen_voice=""
    if (( ${#VOICES[@]} > 0 )); then
        chosen_voice="${VOICES[0]}"
    else
        chosen_voice="$(select_voice_from_menu "Pick a default Qwen3-TTS voice" "Aiden" \
            "Aiden" "Aiden (English male)" "Ryan" "Ryan (English male)" "Vivian" "Vivian (Chinese female)" \
            "Serena" "Serena (Chinese female)" "Uncle_Fu" "Uncle Fu (Chinese male)" "Dylan" "Dylan (Beijing male)" \
            "Eric" "Eric (Chengdu male)" "Ono_Anna" "Ono Anna (Japanese female)" "Sohee" "Sohee (Korean female)")"
    fi

    if (( CUDA )); then
        echo ""
        if add_cuda_runtime "$engine_dir" torch; then
            test_cuda_synthesis "$engine_dir" "$dst_wrapper" "$chosen_voice" || true
        fi
    fi

    if (( SMOKE_TEST )); then
        echo ""
        log C_YELLOW "  Running smoke test (first run downloads the model)..."
        local test_out="$output_dir/test.wav"
        invoke_uv run --project "$engine_dir" python "$dst_wrapper" --text "Hello from Qwen3 TTS" --voice "$chosen_voice" --output "$test_out"
        test_audio_file "$test_out" || exit 1
    fi

    write_engine_manifest "$engine_dir" "${qwen_ids[@]}"
    echo ""
    log C_GREEN "  Qwen3-TTS installed at: $engine_dir"
}

install_tontaube_flash() {
    write_engine_banner "Tontaube Flash Installer"
    local os_name arch_name
    os_name="$(uname -s)"
    arch_name="$(uname -m)"
    case "$os_name/$arch_name" in
        Linux/x86_64) ;;
        Linux/aarch64|Linux/arm64|Darwin/arm64)
            if (( CUDA )); then
                log C_RED "  [ERROR] --cuda is only available on Linux x86_64."
                exit 1
            fi
            ;;
        *)
            log C_RED "  [ERROR] Tontaube Flash supports Linux x86_64, Linux arm64 and macOS Apple silicon; this machine is $os_name $arch_name."
            exit 1
            ;;
    esac

    ensure_uv 0
    local ef=0; effective_force_for "Tontaube Flash" && ef=1 || true
    local engine_dir="$(copyspeech_engine_root)/tontaube-flash"
    new_engine_project "$engine_dir" "$ef" "3.12"
    set_engine_python_pin "$engine_dir" "3.12" ">=3.12,<3.13"

    local scripts_dir="$engine_dir/scripts" voices_dir="$engine_dir/voices" output_dir="$engine_dir/output"
    mkdir -p "$scripts_dir" "$voices_dir" "$output_dir"

    echo ""
    log C_YELLOW "  [STEP] engine"
    log C_GRAY "  Installing numpy (Python 3.12)..."
    if ! invoke_uv add --project "$engine_dir" --python 3.12 "numpy>=1.26,<3"; then
        log C_RED "  [ERROR] engine (uv add failed)"
        exit 1
    fi

    local src_dir="$SCRIPT_DIR/engines"
    log C_GRAY "  Downloading pinned assets (about 670 MB)..."
    invoke_uv run --project "$engine_dir" python "$src_dir/tontaube_assets.py" --engine-dir "$engine_dir"

    copy_wrapper_common "$scripts_dir"
    local dst_wrapper="$scripts_dir/copyspeech-tontaube-flash.py"
    cp -f "$src_dir/copyspeech-tontaube-flash.py" "$dst_wrapper"
    cp -f "$src_dir/tontaube_assets.py" "$scripts_dir/tontaube_assets.py"
    log C_GRAY "  Wrapper installed: $dst_wrapper"
    log C_GREEN "  [DONE] engine"

    local chosen_voice="Marcus"
    if (( SMOKE_TEST )); then
        echo ""
        log C_YELLOW "  [STEP] smoke"
        local test_out="$output_dir/test.wav"
        rm -f "$test_out"
        invoke_uv run --project "$engine_dir" python "$dst_wrapper" --text "Hello from Tontaube Flash." --voice "$chosen_voice" --output "$test_out" --device cpu
        test_audio_file "$test_out" || exit 1
        log C_GREEN "  [DONE] smoke"
    fi

    local profile_json='{
  "schema_version": 1,
  "id": "tontaube-flash-local",
  "name": "Tontaube Flash (Local, English)",
  "engine": "local",
  "voice": "'"$chosen_voice"'",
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
    write_engine_manifest "$engine_dir" Marcus
    echo ""
    log C_GREEN "  Tontaube Flash installed at: $engine_dir"
    write_profile_snippet "$profile_json"

    if (( CUDA )); then
        echo ""
        log C_YELLOW "  [STEP] cuda"
        local cuda_ok=0
        if invoke_uv add --project "$engine_dir" --python 3.12 "torch==2.9.1" "safetensors==0.8.0" \
            && invoke_uv run --project "$engine_dir" python "$src_dir/tontaube_assets.py" --engine-dir "$engine_dir" --gpu \
            && test_cuda_synthesis "$engine_dir" "$dst_wrapper" "$chosen_voice"; then
            cuda_ok=1
        fi
        if (( ! cuda_ok )); then
            log C_RED "  CUDA setup FAILED. The CPU engine is installed and works."
            exit 1
        fi
        log C_GREEN "  [DONE] cuda"
    fi
}

install_neutts() {
    write_engine_banner "NeuTTS Mini 1 Installer"
    ensure_uv 0
    local ef=0; effective_force_for "NeuTTS Mini 1" && ef=1 || true
    local engine_dir="$(copyspeech_engine_root)/neutts"
    new_engine_project "$engine_dir" "$ef" "3.12"
    set_engine_python_pin "$engine_dir" "3.12" ">=3.12,<3.14"

    local scripts_dir="$engine_dir/scripts" output_dir="$engine_dir/output" weights_dir="$engine_dir/weights"
    mkdir -p "$scripts_dir" "$output_dir" "$weights_dir"

    echo ""
    log C_YELLOW "  [STEP] engine"
    log C_GRAY "  Installing neutts 2.1.0 (CPU runtime, no PyTorch, Python 3.12)..."
    if ! invoke_uv add --project "$engine_dir" --python 3.12 "neutts==2.1.0"; then
        log C_RED "  [ERROR] engine (uv add failed)"
        exit 1
    fi

    local weights_ok=1
    if (( SKIP_MODEL_DOWNLOAD )); then
        log C_YELLOW "  Skipping weight download (--skip-model-download)."
        if [[ ! -f "$weights_dir/neutts-backbone-q8_0.gguf" || ! -f "$weights_dir/neutts-decoder-q8_0.gguf" ]]; then
            weights_ok=0
        fi
    else
        log C_YELLOW "  [STEP] weights"
        log C_GRAY "  Downloading the pinned NeuTTS Mini 1 release (about 79 MB)."
        log C_GRAY "  The repo is gated: your Hugging Face account must have accepted its terms,"
        log C_GRAY "  and you must be logged in (hf auth login) or have HF_TOKEN set."
        if ! invoke_uv run --project "$engine_dir" python "$SCRIPT_DIR/engines/fetch-neutts-weights.py" --dest "$weights_dir"; then
            log C_RED "  [ERROR] weights (Hugging Face refused or the download failed)"
            log C_YELLOW "  Accept the terms at https://huggingface.co/neuphonic/neutts-mini-1, then"
            log C_YELLOW "  log in once with 'hf auth login' (or set HF_TOKEN) and re-run the installer."
            exit 1
        fi
        log C_GREEN "  [DONE] weights (sha256 verified)"
    fi

    copy_wrapper_common "$scripts_dir"
    local dst_wrapper="$scripts_dir/copyspeech-neutts.py"
    cp -f "$SCRIPT_DIR/engines/copyspeech-neutts.py" "$dst_wrapper"
    log C_GRAY "  Wrapper installed: $dst_wrapper"
    log C_GREEN "  [DONE] engine"

    local neutts_ids=(Arthur Nora)
    local chosen_voice=""
    if (( ${#VOICES[@]} > 0 )); then
        chosen_voice="${VOICES[0]}"
    else
        chosen_voice="$(select_voice_from_menu "Pick a default NeuTTS Mini 1 voice" "Arthur" \
            "Arthur" "Arthur (British male)" "Nora" "Nora (American female)")"
    fi

    if (( SMOKE_TEST && weights_ok )); then
        echo ""
        log C_YELLOW "  [STEP] smoke"
        local test_out="$output_dir/test.wav"
        rm -f "$test_out"
        invoke_uv run --project "$engine_dir" python "$dst_wrapper" --text "Hello from NeuTTS Mini." --voice "$chosen_voice" --output "$test_out"
        test_audio_file "$test_out" || exit 1
        log C_GREEN "  [DONE] smoke"
    fi

    local profile_json='{
  "schema_version": 1,
  "id": "neutts-local",
  "name": "NeuTTS Mini 1 (Local, English)",
  "engine": "neutts",
  "voice": "'"$chosen_voice"'",
  "speed": 1.0,
  "pitch": 1.0,
  "effects": { "enabled": false, "active_effect": "none" },
  "engine_options": { "engine": "neutts" }
}'
    if (( weights_ok )); then
        write_engine_manifest "$engine_dir" "${neutts_ids[@]}"
        echo ""
        log C_GREEN "  NeuTTS Mini 1 installed at: $engine_dir"
        log C_GRAY "  License: NeuTTS Open License 1.1 (weights/LICENSE). Free research use and"
        log C_GRAY "  limited commercial use; large-revenue commercial deployments need a paid"
        log C_GRAY "  license from Neuphonic. Two built-in English voices, no voice cloning."
        write_profile_snippet "$profile_json"
    else
        log C_RED "  [ERROR] engine (weights missing; re-run without --skip-model-download)"
        exit 1
    fi
}

if [[ -z "$ENGINE" ]]; then
    ENGINE="$(select_extra_engine)"
fi

case "$ENGINE" in
    kitten) install_kitten ;;
    kokoro) install_kokoro ;;
    piper) install_piper ;;
    pocket) install_pocket ;;
    qwen) install_qwen ;;
    tontaube-flash) install_tontaube_flash ;;
    neutts) install_neutts ;;
    *) echo "Unknown extra engine: $ENGINE" >&2; usage >&2; exit 2 ;;
esac
