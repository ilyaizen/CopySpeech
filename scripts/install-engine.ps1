#Requires -Version 5.1
<#
.SYNOPSIS
    Unified primary CopySpeech engine installer (uv, Kale, tiny-voca).

.DESCRIPTION
    Installs uv (automatically when missing) and CopySpeech's primary local
    engines (kale, tiny-voca). Secondary engines (kitten, kokoro, piper,
    pocket, qwen, tontaube-flash, neutts) live in install-extra-engines.ps1 and are
    delegated automatically when passed to -Engine.

.EXAMPLE
    ./scripts/install-engine.ps1
    ./scripts/install-engine.ps1 -Engine kale -SmokeTest
    ./scripts/install-engine.ps1 -Engine tiny-voca -Voices M2,F2 -PauseOnExit
#>

param(
    [ValidateSet("", "uv", "kale", "tiny-voca", "kitten", "kokoro", "piper", "pocket", "qwen", "tontaube-flash", "neutts")]
    [string]$Engine = "",
    [switch]$Force,
    [switch]$Cuda,
    [switch]$SmokeTest,
    [switch]$SkipModelDownload,
    [switch]$SkipVoiceDownload,
    [string[]]$Voices,
    [switch]$PauseOnExit,
    [string]$LogFile = ""
)

$ErrorActionPreference = "Stop"

. "$PSScriptRoot/lib/copyspeech-engine-install.ps1"

if ($LogFile) {
    Set-InstallLogFile -Path $LogFile
}
$effectivePause = [bool]$PauseOnExit -or ($env:COPYSPEECH_PAUSE_ON_EXIT -eq "1")

function Select-PrimaryEngine {
    if (Test-NonInteractive) {
        return "kale"
    }
    Write-Host ""
    Write-Host "  Choose a CopySpeech installer:" -ForegroundColor Cyan
    Write-Host "     1. kale       - Kale TTS (default, ~29 MB, 10 voices, CPU)" -ForegroundColor Gray
    Write-Host "     2. tiny-voca  - tiny-voca (~27 MB, 2 voices, CPU)" -ForegroundColor Gray
    Write-Host "     3. uv         - Install or verify uv only" -ForegroundColor Gray
    Write-Host "     4. extra      - Other local engines (kitten, kokoro, piper, pocket, qwen, tontaube-flash, neutts)" -ForegroundColor Gray
    do {
        $pick = Read-Host "  Pick an option [1-4, default 1]"
        if ([string]::IsNullOrWhiteSpace($pick) -or $pick.Trim() -eq "1") { return "kale" }
        if ($pick.Trim() -eq "2") { return "tiny-voca" }
        if ($pick.Trim() -eq "3") { return "uv" }
        if ($pick.Trim() -eq "4") { return "extra" }
        Write-Host "  Invalid choice; try again." -ForegroundColor Red
    } while ($true)
}

# Copy the shared wrapper helper before the wrapper that imports it.
# Throw on failure so an installed wrapper is never replaced without its helper.
function Copy-WrapperCommon {
    param([Parameter(Mandatory)][string]$ScriptsDir)
    $src = Join-Path $PSScriptRoot "lib/copyspeech_wrapper_common.py"
    $dst = Join-Path $ScriptsDir "copyspeech_wrapper_common.py"
    try {
        Copy-Item $src $dst -Force -ErrorAction Stop
    } catch {
        throw "helper copy failed ($src -> $dst): $_"
    }
    Write-InstallLine "  Helper installed: $dst" Gray
}

function Install-KaleEngine {
    param([switch]$ForceInstall, [switch]$RunSmoke, [string[]]$RequestedVoices)

    Write-EngineBanner -Title "kale-tts-1-nano Installer"
    Ensure-Uv

    $effectiveForce = if ($ForceInstall) {
        $true
    } elseif ($RequestedVoices -and $RequestedVoices.Count -gt 0) {
        $false
    } else {
        Get-Confirmation -Prompt "Reinstall kale from scratch? (deletes the existing engine dir)" -DefaultYes:$false
    }

    $engineDir = Join-Path (Get-CopySpeechEngineRoot) "kale"
    New-EngineProject -EngineDir $engineDir -Force:$effectiveForce -Python "3.12"
    Set-EnginePythonPin -EngineDir $engineDir -PythonVersion "3.12" -RequiresPython ">=3.12,<3.14"

    # The int8 CPU ONNX file, sha256 from the Hugging Face SHA256SUMS.
    $modelSha256 = "4d5269974de4fba7a66f947608a9a5381b4e39c1a8a6073df6001ab7e7f76288"

    Write-InstallLine "" Gray
    Write-InstallLine "  [STEP] engine" Yellow
    Write-InstallLine "  Installing ONNX Runtime, numpy, quickjs (Python 3.12)..." Gray
    Invoke-Uv add --project $engineDir --python 3.12 "onnxruntime" "numpy" "quickjs" "huggingface-hub>=0.34,<2"

    $scriptsDir = Join-Path $engineDir "scripts"
    $voicesDir = Join-Path $engineDir "voices"
    $outputDir = Join-Path $engineDir "output"
    $weightsDir = Join-Path $engineDir "weights"
    $frontendDir = Join-Path $engineDir "frontend"
    New-Item -ItemType Directory -Force $scriptsDir | Out-Null
    New-Item -ItemType Directory -Force $voicesDir | Out-Null
    New-Item -ItemType Directory -Force $outputDir | Out-Null

    Write-InstallLine "  Downloading weights and G2P data (about 29 MB)..." Gray
    Invoke-Uv run --project $engineDir python (Join-Path $PSScriptRoot "engines/fetch-kale-weights.py") --dest $weightsDir

    $model = Join-Path $weightsDir "kale-tts-1-nano.onnx"
    if (-not (Test-Path $model)) { throw "kale model missing after download: $model" }
    $actualSha = (Get-FileHash -Algorithm SHA256 -Path $model).Hash.ToLower()
    if ($actualSha -ne $modelSha256) {
        throw "kale model sha256 mismatch: got $actualSha, expected $modelSha256"
    }
    Write-InstallLine "  Model sha256 verified." Gray

    # Runtime beside the wrapper (its _near walk finds frontend/ one level up).
    Move-Item (Join-Path $weightsDir "python/kale_tts.py") (Join-Path $scriptsDir "kale_tts.py") -Force
    Move-Item (Join-Path $weightsDir "python/kale_frontend.js") (Join-Path $scriptsDir "kale_frontend.js") -Force
    Remove-Item (Join-Path $weightsDir "python") -Recurse -Force -ErrorAction SilentlyContinue
    if (Test-Path $frontendDir) { Remove-Item $frontendDir -Recurse -Force }
    Move-Item (Join-Path $weightsDir "frontend") $frontendDir -Force
    if (-not (Test-Path (Join-Path $frontendDir "words/g2p.bin"))) {
        throw "kale front-end data missing after download: $frontendDir\words"
    }

    Copy-WrapperCommon -ScriptsDir $scriptsDir
    $dstWrapper = Join-Path $scriptsDir "copyspeech-kale.py"
    Copy-Item (Join-Path $PSScriptRoot "engines/copyspeech-kale.py") $dstWrapper -Force
    Write-InstallLine "  Wrapper installed: $dstWrapper" Gray
    Write-InstallLine "  [DONE] engine" Green

    $kaleVoices = @(
        @{ Id = "Kenzie"; Label = "Kenzie (US, esports hype woman)" },
        @{ Id = "Simone"; Label = "Simone (US, deep and confident woman)" },
        @{ Id = "Amy"; Label = "Amy (British, crisp news-style)" },
        @{ Id = "Frankie"; Label = "Frankie (US, detective's partner)" },
        @{ Id = "Darlene"; Label = "Darlene (US, rough low-voiced trucker)" },
        @{ Id = "Owen"; Label = "Owen (US, bright young host)" },
        @{ Id = "Toby"; Label = "Toby (US, mischievous prankster)" },
        @{ Id = "Jack"; Label = "Jack (British, crisp news-style)" },
        @{ Id = "Earl"; Label = "Earl (US, jazz granddad)" },
        @{ Id = "Magnus"; Label = "Magnus (US, deep trailer narrator)" }
    )
    $kaleIds = $kaleVoices | ForEach-Object { $_.Id }
    $chosenVoice = if ($RequestedVoices -and ($RequestedVoices[0] -in $kaleIds)) { $RequestedVoices[0] } else { "Kenzie" }

    if ($RunSmoke) {
        Write-InstallLine "" Gray
        Write-InstallLine "  [STEP] smoke" Yellow
        $testOut = Join-Path $outputDir "test.wav"
        Invoke-Uv run --project $engineDir python "$dstWrapper" --text "Hello from kale." --voice $chosenVoice --output "$testOut"
        if (-not (Test-AudioFile -Path $testOut)) { throw "kale smoke test failed" }
        Write-InstallLine "  [DONE] smoke" Green
    }

    $profileJson = @"
{
  "schema_version": 1,
  "id": "kale-local",
  "name": "kale (Local, English)",
  "engine": "local",
  "voice": "$chosenVoice",
  "speed": 1.0,
  "pitch": 1.0,
  "effects": { "enabled": false, "active_effect": "none" },
  "engine_options": {
    "engine": "local",
    "preset": "kale",
    "command": "uv",
    "args_template": ["run", "--project", "{engine_dir}/kale", "python", "{engine_dir}/kale/scripts/copyspeech-kale.py", "--text-file", "{input}", "--voice", "{voice}", "--output", "{output}", "--speed", "{speed}"]
  }
}
"@

    Write-EngineManifest -EngineDir $engineDir -VoicesInstalled $kaleIds

    Write-InstallLine "" Gray
    Write-InstallLine "  kale-tts-1-nano installed at: $engineDir" Green
    Write-InstallLine "  Voice note (Maya-1 use policy): the voices are synthetic designs;" Gray
    Write-InstallLine "  never present their output as a recording of a human being." Gray
    Write-ProfileSnippet -Json $profileJson
}

function Install-TinyVocaEngine {
    param([switch]$ForceInstall, [switch]$RunSmoke, [string[]]$RequestedVoices)

    Write-EngineBanner -Title "tiny-voca Installer"
    Ensure-Uv

    $effectiveForce = if ($ForceInstall) {
        $true
    } elseif ($RequestedVoices -and $RequestedVoices.Count -gt 0) {
        $false
    } else {
        Get-Confirmation -Prompt "Reinstall tiny-voca from scratch? (deletes the existing engine dir)" -DefaultYes:$false
    }

    $engineDir = Join-Path (Get-CopySpeechEngineRoot) "tiny-voca"
    # Pin Python 3.12 because onnxruntime does not yet publish cp315 wheels.
    New-EngineProject -EngineDir $engineDir -Force:$effectiveForce -Python "3.12"
    Set-EnginePythonPin -EngineDir $engineDir -PythonVersion "3.12" -RequiresPython ">=3.12,<3.14"

    # Use GitHub commit archive URL so fresh Windows 11 installs do not require git.exe.
    $dizionePkg = "dizione @ https://github.com/n4ze3m/dizione/archive/8cd889e4de7be6bd1dd2e6891344a0729fa14dd4.zip"
    $modelSha256 = "fe6d918791a15b82e37465981d7f27a070e46b46635e5a3482fc8dff87a1ae46"

    Write-InstallLine "" Gray
    Write-InstallLine "  [STEP] engine" Yellow
    Write-InstallLine "  Installing ONNX Runtime, numpy, soundfile, dizione (Python 3.12)..." Gray
    Invoke-Uv add --project $engineDir --python 3.12 "onnxruntime" "numpy" "soundfile" "huggingface-hub>=0.34,<2" $dizionePkg

    $scriptsDir = Join-Path $engineDir "scripts"
    $voicesDir = Join-Path $engineDir "voices"
    $outputDir = Join-Path $engineDir "output"
    $weightsDir = Join-Path $engineDir "weights"
    New-Item -ItemType Directory -Force $scriptsDir | Out-Null
    New-Item -ItemType Directory -Force $voicesDir | Out-Null
    New-Item -ItemType Directory -Force $outputDir | Out-Null

    Write-InstallLine "  Downloading weights (about 27 MB)..." Gray
    Invoke-Uv run --project $engineDir python (Join-Path $PSScriptRoot "engines/fetch-tiny-voca-weights.py") --dest $weightsDir

    $model = Join-Path $weightsDir "onnx\model.onnx"
    if (-not (Test-Path $model)) { throw "tiny-voca model missing after download: $model" }
    $actualSha = (Get-FileHash -Algorithm SHA256 -Path $model).Hash.ToLower()
    if ($actualSha -ne $modelSha256) {
        throw "tiny-voca model sha256 mismatch: got $actualSha, expected $modelSha256"
    }
    Write-InstallLine "  Model sha256 verified." Gray

    Copy-WrapperCommon -ScriptsDir $scriptsDir
    $dstWrapper = Join-Path $scriptsDir "copyspeech-tiny-voca.py"
    Copy-Item (Join-Path $PSScriptRoot "engines/copyspeech-tiny-voca.py") $dstWrapper -Force
    Write-InstallLine "  Wrapper installed: $dstWrapper" Gray
    Write-InstallLine "  [DONE] engine" Green

    $tinyVoices = @(
        @{ Id = "F2"; Label = "F2 (female)" },
        @{ Id = "M2"; Label = "M2 (male)" }
    )
    $chosenVoice = if ($RequestedVoices -and ($RequestedVoices[0] -in @("F2", "M2"))) { $RequestedVoices[0] } else { "M2" }

    if ($RunSmoke) {
        Write-InstallLine "" Gray
        Write-InstallLine "  [STEP] smoke" Yellow
        $testOut = Join-Path $outputDir "test.wav"
        Invoke-Uv run --project $engineDir python "$dstWrapper" --text "Hello from tiny voca." --voice $chosenVoice --output "$testOut"
        if (-not (Test-AudioFile -Path $testOut)) { throw "tiny-voca smoke test failed" }
        Write-InstallLine "  [DONE] smoke" Green
    }

    $profileJson = @"
{
  "schema_version": 1,
  "id": "tiny-voca-local",
  "name": "tiny-voca (Local, English)",
  "engine": "local",
  "voice": "$chosenVoice",
  "speed": 1.0,
  "pitch": 1.0,
  "effects": { "enabled": false, "active_effect": "none" },
  "engine_options": {
    "engine": "local",
    "preset": "tiny-voca",
    "command": "uv",
    "args_template": ["run", "--project", "{engine_dir}/tiny-voca", "python", "{engine_dir}/tiny-voca/scripts/copyspeech-tiny-voca.py", "--text-file", "{input}", "--voice", "{voice}", "--output", "{output}", "--speed", "{speed}"]
  }
}
"@

    Write-EngineManifest -EngineDir $engineDir -VoicesInstalled ($tinyVoices.Id)

    Write-InstallLine "" Gray
    Write-InstallLine "  tiny-voca installed at: $engineDir" Green
    Write-ProfileSnippet -Json $profileJson
}

# Run the secondary installer. This script owns the console pause, so clear the
# flag the app sets. The child inherits it and would pause a second time.
function Invoke-ExtraEngineInstaller {
    param([Parameter(Mandatory)][hashtable]$Params)
    $savedPause = $env:COPYSPEECH_PAUSE_ON_EXIT
    $env:COPYSPEECH_PAUSE_ON_EXIT = $null
    try {
        & "$PSScriptRoot/install-extra-engines.ps1" @Params | Out-Host
    } finally {
        $env:COPYSPEECH_PAUSE_ON_EXIT = $savedPause
    }
}

$exitCode = 0
try {
    $Voices = ConvertTo-VoiceIds $Voices
    if ([string]::IsNullOrWhiteSpace($Engine)) {
        $Engine = Select-PrimaryEngine
    }

    switch ($Engine) {
        "uv" {
            Write-EngineBanner -Title "uv Installer for CopySpeech"
            Ensure-Uv -ForceReinstall:$Force
        }
        "kale" {
            Install-KaleEngine -ForceInstall:$Force -RunSmoke:$SmokeTest -RequestedVoices $Voices
        }
        "tiny-voca" {
            Install-TinyVocaEngine -ForceInstall:$Force -RunSmoke:$SmokeTest -RequestedVoices $Voices
        }
        "extra" {
            Invoke-ExtraEngineInstaller -Params @{
                Force = $Force; Cuda = $Cuda; SmokeTest = $SmokeTest
                SkipModelDownload = $SkipModelDownload; SkipVoiceDownload = $SkipVoiceDownload
                Voices = $Voices; LogFile = $LogFile
            }
            if ($LASTEXITCODE -ne 0) { $exitCode = $LASTEXITCODE }
        }
        default {
            Invoke-ExtraEngineInstaller -Params @{
                Engine = $Engine; Force = $Force; Cuda = $Cuda; SmokeTest = $SmokeTest
                SkipModelDownload = $SkipModelDownload; SkipVoiceDownload = $SkipVoiceDownload
                Voices = $Voices; LogFile = $LogFile
            }
            if ($LASTEXITCODE -ne 0) { $exitCode = $LASTEXITCODE }
        }
    }
} catch {
    Write-InstallLine "  [ERROR] $_" Red
    $exitCode = 1
} finally {
    Write-InstallExitMarker -ExitCode $exitCode
    if ($effectivePause) {
        Invoke-PauseOnExit -ExitCode $exitCode
    }
}
exit $exitCode
