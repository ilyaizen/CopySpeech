#Requires -Version 5.1
<#
.SYNOPSIS
    Installs TontaubeV1.1 Flash for CopySpeech via uv (CPU by default, CUDA optional).

.DESCRIPTION
    Creates a uv-managed project under %LOCALAPPDATA%\CopySpeech\engines\tontaube-flash
    on Python 3.12, installs numpy, then downloads pinned assets with a sha256 check
    each (scripts/tontaube-flash/tontaube_assets.py):

      * the upstream Python package, tag v1.2.0 (code only, Apache-2.0)
      * the prebuilt native engine library from the v1.2.0 release
      * the weights, Hugging Face TontaubeAI/TontaubeV1.1-Flash at a fixed revision
        (about 670 MB for the CPU engine)

    Everything stays inside the engine folder: upstream/, weights/, and cache/.
    CPU: Windows x86_64 only on this script. No PyTorch.

    -Cuda adds the GPU engine on top of the CPU one: PyTorch 2.9.1+cu126, Triton
    (triton-windows 3.5.1.post24), safetensors, and 700 MB of GPU weights. It needs
    an NVIDIA GPU and is verified with a real CUDA synthesis. The install is about
    4 GB and the first CUDA load compiles kernels for about a minute (cached in
    cache/triton). The CUDA engine never falls back to the CPU: if the check fails,
    this script exits 1 and the CPU engine stays installed and usable.

    Licensing: code and weights Apache-2.0; the NOTICE files stay beside them.
    Parts derived from third-party models keep their licenses (see
    weights\THIRD_PARTY_NOTICES.md). Never use the voice to impersonate people or
    to mislead; disclose synthetic speech where it could pass for a recording.

.PARAMETER Force
    Recreate the engine project from scratch (deletes the engine folder, weights included).

.PARAMETER Cuda
    Also install the CUDA engine runtime and its weights, then verify it.

.PARAMETER SmokeTest
    Synthesize one clip on the CPU engine after install.

.PARAMETER Voices
    App-driven voice selection. Accepted for the shared install-dialog contract;
    the model has one voice (Marcus), so nothing depends on it.

.EXAMPLE
    ./scripts/install-tontaube-flash.ps1
    ./scripts/install-tontaube-flash.ps1 -Cuda -SmokeTest
#>

param(
    [switch]$Force,
    [switch]$Cuda,
    [switch]$SmokeTest,
    [string[]]$Voices
)

$ErrorActionPreference = "Stop"

. "$PSScriptRoot/lib/copyspeech-engine-install.ps1"

$Voices = ConvertTo-VoiceIds $Voices

Write-EngineBanner -Title "Tontaube Flash Installer"

# Fail before touching disk: the pinned native library is x86_64 only. A
# 32-bit or ARM64 host would fail later, and less clearly.
$arch = if ($env:PROCESSOR_ARCHITEW6432) { $env:PROCESSOR_ARCHITEW6432 } else { $env:PROCESSOR_ARCHITECTURE }
if ($arch -ne "AMD64") {
    throw "Tontaube Flash needs Windows x86_64; this machine reports $arch."
}

Require-Uv

# Interactive force prompt: -Force bypasses; a blank Enter keeps the install.
# -Voices (app-driven) is non-interactive: never destructively reinstall.
$effectiveForce = if ($Force) {
    $true
} elseif ($Voices) {
    $false
} else {
    Get-Confirmation -Prompt "Reinstall Tontaube Flash from scratch? (deletes the existing engine dir and weights)" -DefaultYes:$false
}

$EngineDir = Join-Path (Get-CopySpeechEngineRoot) "tontaube-flash"
New-EngineProject -EngineDir $EngineDir -Force:$effectiveForce

# The verified runtime is Python 3.12 (upstream pins <3.13). uv init wrote the
# host Python as the floor; replace it.
$pyproject = Join-Path $EngineDir "pyproject.toml"
if (Test-Path $pyproject) {
    $content = Get-Content $pyproject -Raw
    $content = $content -replace 'requires-python = .*', 'requires-python = ">=3.12,<3.13"'
    Set-Content $pyproject $content -Encoding ascii
}

Write-Host ""
Write-Host "  [STEP] engine" -ForegroundColor Yellow
Write-Host "  Installing numpy (Python 3.12)..." -ForegroundColor Gray
Invoke-Uv add --project $EngineDir --python 3.12 "numpy>=1.26,<3"

$scriptsDir = Join-Path $EngineDir "scripts"
$voicesDir = Join-Path $EngineDir "voices"
$outputDir = Join-Path $EngineDir "output"
New-Item -ItemType Directory -Force $scriptsDir | Out-Null
New-Item -ItemType Directory -Force $voicesDir | Out-Null
New-Item -ItemType Directory -Force $outputDir | Out-Null

# Download and verify the pinned assets. Verified files already on disk are
# kept, so a re-run never re-downloads the weights.
$srcDir = Join-Path $PSScriptRoot "tontaube-flash"
Write-Host "  Downloading pinned assets (about 670 MB)..." -ForegroundColor Gray
Invoke-Uv run --project $EngineDir python (Join-Path $srcDir "tontaube_assets.py") --engine-dir $EngineDir

$dstWrapper = Join-Path $scriptsDir "copyspeech-tontaube-flash.py"
Copy-Item (Join-Path $PSScriptRoot "tontaube-flash/copyspeech-tontaube-flash.py") $dstWrapper -Force
Copy-Item (Join-Path $PSScriptRoot "tontaube-flash/tontaube_assets.py") (Join-Path $scriptsDir "tontaube_assets.py") -Force
Write-Host "  Wrapper installed: $dstWrapper" -ForegroundColor Gray
Write-Host "  [DONE] engine" -ForegroundColor Green

$chosenVoice = "Marcus"

if ($SmokeTest) {
    Write-Host ""
    Write-Host "  Running smoke test (CPU)..." -ForegroundColor Yellow
    $testOut = Join-Path $outputDir "test.wav"
    Remove-Item -Force -ErrorAction SilentlyContinue $testOut
    Invoke-Uv run --project $EngineDir python "$dstWrapper" --text "Hello from Tontaube Flash." --voice $chosenVoice --output "$testOut" --device cpu
    if (-not (Test-AudioFile -Path $testOut)) { Write-Host "  Smoke test FAILED." -ForegroundColor Red; exit 1 }
}

$profileJson = @"
{
  "schema_version": 1,
  "id": "tontaube-flash-local",
  "name": "Tontaube Flash (Local, English)",
  "engine": "local",
  "voice": "$chosenVoice",
  "speed": 1.0,
  "pitch": 1.0,
  "effects": { "enabled": false, "active_effect": "none" },
  "engine_options": {
    "engine": "local",
    "preset": "tontaube-flash",
    "command": "uv",
    "args_template": ["run", "--project", "{engine_dir}/tontaube-flash", "python", "{engine_dir}/tontaube-flash/scripts/copyspeech-tontaube-flash.py", "--text-file", "{input}", "--voice", "{voice}", "--output", "{output}", "--speed", "{speed}"]
  }
}
"@

Write-EngineManifest -EngineDir $EngineDir -VoicesInstalled @("Marcus")

Write-Host ""
Write-Host "  Tontaube Flash installed at: $EngineDir" -ForegroundColor Green
Write-Host "  License: Apache-2.0 (code and weights). Keep the NOTICE files." -ForegroundColor Gray
Write-Host "  Voice note: never use the voice to impersonate people or to mislead;" -ForegroundColor Gray
Write-Host "  disclose synthetic speech where it could pass for a recording." -ForegroundColor Gray
Write-ProfileSnippet -Json $profileJson

# Optional CUDA engine, after the CPU install is complete and recorded. A
# failure here exits non-zero and says so; it never hides behind the CPU.
if ($Cuda) {
    Write-Host ""
    Write-Host "  [STEP] cuda" -ForegroundColor Yellow
    if (-not (Get-Command nvidia-smi -ErrorAction SilentlyContinue)) {
        Write-Host "  nvidia-smi not found: an NVIDIA GPU and driver are required." -ForegroundColor Yellow
    }
    $cudaOk = $false
    try {
        # PyPI torch is CPU-only on Windows, so torch comes from the cu126 index.
        # Exact versions: the combination verified on an RTX 3050 Ti (sm_86).
        # Blackwell (RTX 50) needs a newer CUDA build and is not covered here.
        if ((Get-Content $pyproject -Raw) -notmatch 'pytorch-cu126') {
            Add-Content $pyproject "`n[[tool.uv.index]]`nname = `"pytorch-cu126`"`nurl = `"https://download.pytorch.org/whl/cu126`"`nexplicit = true`n"
            Add-Content $pyproject "`n[tool.uv.sources]`ntorch = { index = `"pytorch-cu126`" }`n"
        }
        Write-Host "  Installing PyTorch 2.9.1+cu126, triton-windows, safetensors (about 3 GB)..." -ForegroundColor Gray
        Invoke-Uv add --project $EngineDir --python 3.12 "torch==2.9.1+cu126" "triton-windows==3.5.1.post24" "safetensors==0.8.0"
        Write-Host "  Downloading CUDA weights (about 700 MB)..." -ForegroundColor Gray
        Invoke-Uv run --project $EngineDir python (Join-Path $srcDir "tontaube_assets.py") --engine-dir $EngineDir --gpu
        Write-Host "  Compiling kernels on first load takes about a minute..." -ForegroundColor Gray
        # The helper's pipeline also carries uv's stdout; its verdict is the last item.
        $cudaOk = (@(Test-CudaSynthesis -EngineDir $EngineDir -Wrapper $dstWrapper -Voice $chosenVoice)[-1] -eq $true)
    } catch {
        Write-Host "  [ERROR] cuda ($_)" -ForegroundColor Red
    }
    if (-not $cudaOk) {
        Write-Host "  CUDA setup FAILED. The CPU engine is installed and works." -ForegroundColor Red
        Write-Host "  The CUDA engine has no CPU fallback; fix the GPU runtime and re-run with -Cuda." -ForegroundColor Red
        exit 1
    }
    Write-Host "  [DONE] cuda" -ForegroundColor Green
}
