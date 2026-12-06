#!/usr/bin/env bash
#
# Shared helpers for CopySpeech uv-based engine installers (Linux/macOS port).
#
# PROGRESS MARKERS
# ----------------
#     [STEP] <name>   - a phase started
#     [DONE] <name>   - a phase completed
#     [ERROR] <name>  - a phase failed (trailing ': <detail>' optional)
#
# NONINTERACTIVE MODE
# -------------------
# COPYSPEECH_NONINTERACTIVE=1 means the app (not a human) is driving: every
# interactive helper silently takes its default in that mode.

if [[ -t 1 ]]; then
    # shellcheck disable=SC2034
    C_RESET=$'\033[0m' C_RED=$'\033[31m' C_GREEN=$'\033[32m' C_YELLOW=$'\033[33m'
    # shellcheck disable=SC2034
    C_MAGENTA=$'\033[35m' C_CYAN=$'\033[36m' C_GRAY=$'\033[90m' C_DGRAY=$'\033[90m'
else
    # shellcheck disable=SC2034
    C_RESET="" C_RED="" C_GREEN="" C_YELLOW=""
    # shellcheck disable=SC2034
    C_MAGENTA="" C_CYAN="" C_GRAY="" C_DGRAY=""
fi

log() {
    local color_name=$1
    shift
    local color="${!color_name}"
    printf '%s%s%s\n' "$color" "$*" "$C_RESET"
}

add_uv_to_path() {
    # Keep in step with uv_candidates_in() in src-tauri/src/commands/install.rs.
    local candidates=(
        "$HOME/.local/bin"
        "$HOME/.cargo/bin"
        "/usr/local/bin"
        "/opt/homebrew/bin"
        "/usr/bin"
    )
    local dir
    for dir in "${candidates[@]}"; do
        if [[ -x "$dir/uv" && ":$PATH:" != *":$dir:"* ]]; then
            PATH="$dir:$PATH"
            log C_GRAY "  Added to PATH for this run: $dir"
        fi
    done
}

ensure_uv() {
    local force_reinstall=${1:-0}
    if ! (( force_reinstall )); then
        if ! command -v uv >/dev/null 2>&1; then
            add_uv_to_path
        fi
        if command -v uv >/dev/null 2>&1; then
            log C_GREEN "  Found uv: $(uv --version)"
            return 0
        fi
    fi

    echo ""
    log C_YELLOW "  [STEP] uv"
    log C_GRAY "  uv was not found. Installing uv automatically..."
    log C_DGRAY "  > curl -fsSL --max-time 120 https://astral.sh/uv/install.sh | sh"
    if ! curl -fsSL --max-time 120 https://astral.sh/uv/install.sh | sh; then
        log C_RED "  [ERROR] uv (Astral installer failed)"
        log C_GRAY "  Install uv manually from https://docs.astral.sh/uv/ and retry."
        exit 1
    fi

    add_uv_to_path
    if command -v uv >/dev/null 2>&1; then
        log C_GREEN "  uv installed: $(uv --version)"
        log C_GREEN "  [DONE] uv"
    else
        log C_RED "  [ERROR] uv (uv was not found after Astral script)"
        log C_GRAY "  Install uv manually from https://docs.astral.sh/uv/ and retry."
        exit 1
    fi
}

require_uv() {
    ensure_uv 0
}

copyspeech_engine_root() {
    case "$(uname -s)" in
        Darwin)
            printf '%s\n' "$HOME/Library/Application Support/CopySpeech/engines"
            ;;
        *)
            printf '%s\n' "${XDG_DATA_HOME:-$HOME/.local/share}/CopySpeech/engines"
            ;;
    esac
}

set_engine_python_pin() {
    local engine_dir=$1
    local python_ver=$2
    local requires_python=${3:-">=3.12,<3.14"}
    log C_GRAY "  Ensuring Python $python_ver via uv..."
    uv python install "$python_ver" >/dev/null 2>&1 || true
    if [[ -f "$engine_dir/pyproject.toml" ]]; then
        if grep -qE '^requires-python[[:space:]]*=' "$engine_dir/pyproject.toml"; then
            sed -i.bak "s|^requires-python[[:space:]]*=.*|requires-python = \"$requires_python\"|" "$engine_dir/pyproject.toml"
            rm -f "$engine_dir/pyproject.toml.bak"
        else
            printf '\nrequires-python = "%s"\n' "$requires_python" >> "$engine_dir/pyproject.toml"
        fi
    fi
    printf '%s\n' "$python_ver" > "$engine_dir/.python-version"
}

new_engine_project() {
    local engine_dir=$1
    local force=${2:-0}
    local python_ver=${3:-}
    if [[ -e "$engine_dir" ]] && (( force )); then
        log C_YELLOW "  Removing existing engine dir (--force): $engine_dir"
        rm -rf "$engine_dir"
    elif [[ -f "$engine_dir/pyproject.toml" && ! -f "$engine_dir/manifest.json" ]]; then
        log C_YELLOW "  Detected incomplete previous install; resetting project environment..."
        rm -rf "$engine_dir/.venv" "$engine_dir/pyproject.toml" "$engine_dir/uv.lock" "$engine_dir/.python-version"
    fi

    if [[ ! -e "$engine_dir" ]]; then
        mkdir -p "$engine_dir"
        log C_GRAY "  Created: $engine_dir"
    fi
    if [[ ! -f "$engine_dir/pyproject.toml" ]]; then
        local project_name
        project_name="copyspeech-$(basename "$engine_dir")"
        if [[ -n "$python_ver" ]]; then
            log C_GRAY "  Running: uv init --bare --python $python_ver --name $project_name ($engine_dir)"
            invoke_uv init --bare --python "$python_ver" --name "$project_name" "$engine_dir"
        else
            log C_GRAY "  Running: uv init --bare --name $project_name ($engine_dir)"
            invoke_uv init --bare --name "$project_name" "$engine_dir"
        fi
    fi
}

invoke_uv() {
    log C_DGRAY "  > uv $*"
    local rc=0
    uv "$@" || rc=$?
    if (( rc != 0 )); then
        printf 'uv exited with code %s\n' "$rc" >&2
        return "$rc"
    fi
}

add_cuda_runtime() {
    local engine_dir=$1
    local runtime=${2:-onnx}
    local failed=0
    log C_YELLOW "  [STEP] cuda"
    if [[ "$runtime" == "torch" ]]; then
        if ! invoke_uv add --project "$engine_dir" "torch==2.8.0" "torchaudio==2.8.0"; then
            failed=1
        fi
    else
        local pyproject="$engine_dir/pyproject.toml"
        if ! grep -q 'exclude-dependencies' "$pyproject"; then
            if grep -qE '^\[tool\.uv\][[:space:]]*$' "$pyproject"; then
                sed -i.bak -E 's/^\[tool\.uv\][[:space:]]*$/[tool.uv]\nexclude-dependencies = ["onnxruntime"]/' "$pyproject"
                rm -f "${pyproject}.bak"
            else
                printf '\n[tool.uv]\nexclude-dependencies = ["onnxruntime"]\n' >> "$pyproject"
            fi
        fi
        if ! invoke_uv add --project "$engine_dir" "onnxruntime-gpu==1.30.0" \
            "nvidia-cuda-runtime==13.0.96" "nvidia-cuda-nvrtc==13.0.88" \
            "nvidia-cudnn-cu13==9.24.0.43" "nvidia-cublas==13.1.1.3" \
            "nvidia-cufft==12.0.0.61"; then
            failed=1
        elif ! invoke_uv sync --project "$engine_dir" --reinstall-package onnxruntime-gpu; then
            failed=1
        fi
    fi
    if (( failed )); then
        log C_RED "  [ERROR] cuda (uv add failed)"
        return 1
    fi
    log C_GREEN "  [DONE] cuda"
}

test_cuda_synthesis() {
    local engine_dir=$1
    local wrapper=$2
    local voice=$3
    log C_YELLOW "  [STEP] cuda-check"
    local out="$engine_dir/output/cuda-check.wav"
    mkdir -p "$(dirname "$out")"
    rm -f "$out"
    if ! invoke_uv run --project "$engine_dir" python "$wrapper" \
        --text "GPU check" --voice "$voice" --output "$out" --device cuda; then
        log C_RED "  [ERROR] cuda-check (synthesis failed)"
        log C_YELLOW "  GPU synthesis failed; the engine still works on CPU."
        return 1
    fi
    if ! test_audio_file "$out"; then
        log C_RED "  [ERROR] cuda-check (no audio produced)"
        return 1
    fi
    log C_GREEN "  [DONE] cuda-check"
    log C_GRAY "  Enable 'GPU acceleration' in this engine's settings to use it."
}

test_audio_file() {
    local path=$1
    if [[ ! -f "$path" ]]; then
        log C_RED "  ERROR: expected audio file not found: $path"
        return 1
    fi
    local size
    size=$(wc -c < "$path")
    size="${size//[[:space:]]/}"
    if (( size <= 44 )); then
        log C_RED "  ERROR: audio file is empty/too small ($size bytes): $path"
        return 1
    fi
    log C_GREEN "  OK: audio file $path ($size bytes)"
}

write_engine_manifest() {
    local engine_dir=$1
    shift
    local version="1.0"
    local voices_json=""
    local v first=1
    for v in "$@"; do
        if (( first )); then
            first=0
        else
            voices_json+=", "
        fi
        voices_json+="\"$v\""
    done
    local manifest_path="$engine_dir/manifest.json"
    printf '{\n  "version": "%s",\n  "voices_installed": [%s],\n  "installed_at": "%s"\n}\n' \
        "$version" "$voices_json" "$(date -Iseconds)" > "$manifest_path"
    log C_GREEN "  [DONE] manifest ($# voices)"
}

is_noninteractive() {
    [[ "${COPYSPEECH_NONINTERACTIVE:-}" == "1" ]]
}

write_engine_banner() {
    local title=$1
    local bar="========================================"
    local pad=$((37 - ${#title}))
    if (( pad < 1 )); then
        pad=1
    fi
    log C_MAGENTA ""
    log C_MAGENTA "  $bar"
    log C_MAGENTA "  |  ${title}$(printf '%*s' "$pad" '')|"
    log C_MAGENTA "  $bar"
    log C_MAGENTA ""
}

get_confirmation() {
    local prompt=$1
    local default_yes=${2:-0}
    local default="N"
    if (( default_yes )); then
        default="Y"
    fi
    if is_noninteractive; then
        if (( default_yes )); then
            return 0
        fi
        return 1
    fi
    log C_YELLOW "  $prompt"
    local answer=""
    read -r -p "  Proceed? (y/N) [$default] " answer
    if [[ -z "${answer//[[:space:]]/}" ]]; then
        answer="$default"
    fi
    [[ "${answer^^}" == "Y" ]]
}

select_voice_from_menu() {
    local title=$1
    local default_id=$2
    shift 2
    local ids=() labels=()
    while (( $# > 1 )); do
        ids+=("$1")
        labels+=("$2")
        shift 2
    done
    local count=${#ids[@]}
    if (( count == 1 )); then
        printf '%s\n' "${ids[0]}"
        return 0
    fi
    if [[ -z "$default_id" ]]; then
        default_id="${ids[0]}"
    fi
    if is_noninteractive; then
        printf '%s\n' "$default_id"
        return 0
    fi
    echo "" >&2
    log C_CYAN "  $title" >&2
    local i marker
    for ((i = 0; i < count; i++)); do
        marker=""
        if [[ "${ids[i]}" == "$default_id" ]]; then
            marker=" (default)"
        fi
        printf '    %2d. %s - %s%s\n' "$((i + 1))" "${ids[i]}" "${labels[i]}" "$marker" >&2
    done
    local choice
    while true; do
        read -r -p "  Pick a voice [1-$count] " choice
        if [[ -z "${choice//[[:space:]]/}" ]]; then
            printf '%s\n' "$default_id"
            return 0
        fi
        if [[ "$choice" =~ ^[0-9]+$ ]] && (( choice >= 1 && choice <= count )); then
            printf '%s\n' "${ids[choice - 1]}"
            return 0
        fi
        log C_RED "  Invalid choice; try again."
    done
}

write_profile_snippet() {
    local json=$1
    echo ""
    log C_CYAN "  Paste this into a CopySpeech profile (Engine settings -> Import):"
    log C_DGRAY "  ----------------------------------------------------------------"
    local line
    while IFS= read -r line; do
        log C_GRAY "  $line"
    done <<< "$json"
    log C_DGRAY "  ----------------------------------------------------------------"
    echo ""
}
