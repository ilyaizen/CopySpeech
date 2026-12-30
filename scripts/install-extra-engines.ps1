#Requires -Version 5.1
<#
.SYNOPSIS
    Consolidated installer for secondary local CopySpeech TTS engines.

.DESCRIPTION
    Holds the non-primary local engines (kitten, kokoro, piper, pocket, qwen,
    tontaube-flash, neutts) in one file. Primary engines (kale, tiny-voca, uv)
    live in install-engine.ps1.
#>

param(
    [ValidateSet("", "kitten", "kokoro", "piper", "pocket", "qwen", "tontaube-flash", "neutts")]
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

function Select-ExtraEngine {
    if (Test-NonInteractive) {
        throw "Engine name is required in non-interactive mode."
    }
    Write-Host ""
    Write-Host "  Choose an extra local engine:" -ForegroundColor Cyan
    Write-Host "     1. kitten          - Kitten TTS (28-82 MB, CPU/GPU)" -ForegroundColor Gray
    Write-Host "     2. kokoro          - Kokoro TTS (~353 MB, CPU/GPU)" -ForegroundColor Gray
    Write-Host "     3. piper           - Piper TTS (~63 MB/voice)" -ForegroundColor Gray
    Write-Host "     4. pocket          - Kyutai Pocket TTS (CPU/GPU)" -ForegroundColor Gray
    Write-Host "     5. qwen            - Qwen3-TTS (~2.5-4.5 GB, multilingual)" -ForegroundColor Gray
    Write-Host "     6. tontaube-flash  - Tontaube Flash (~670 MB, CPU/GPU)" -ForegroundColor Gray
    Write-Host "     7. neutts          - NeuTTS Mini 1 (~79 MB, 2 voices, CPU, gated)" -ForegroundColor Gray
    $map = @{ "1" = "kitten"; "2" = "kokoro"; "3" = "piper"; "4" = "pocket"; "5" = "qwen"; "6" = "tontaube-flash"; "7" = "neutts" }
    do {
        $pick = Read-Host "  Pick an engine [1-7]"
        if ($map.ContainsKey($pick.Trim())) { return $map[$pick.Trim()] }
        Write-Host "  Invalid choice; try again." -ForegroundColor Red
    } while ($true)
}

function Get-EffectiveForce {
    param([string]$Label, [switch]$ForceFlag, [string[]]$RequestedVoices)
    if ($ForceFlag) { return $true }
    if ($RequestedVoices -and $RequestedVoices.Count -gt 0) { return $false }
    return Get-Confirmation -Prompt "Reinstall $Label from scratch? (deletes the existing engine dir)" -DefaultYes:$false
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

function Install-KittenEngine {
    param([switch]$ForceInstall, [switch]$UseCuda, [switch]$RunSmoke, [string[]]$RequestedVoices)

    Write-EngineBanner -Title "Kitten TTS Installer"
    Ensure-Uv
    $effectiveForce = Get-EffectiveForce -Label "KittenTTS" -ForceFlag:$ForceInstall -RequestedVoices $RequestedVoices

    $engineDir = Join-Path (Get-CopySpeechEngineRoot) "kitten"
    New-EngineProject -EngineDir $engineDir -Force:$effectiveForce

    $wheelUrl = "https://github.com/KittenML/KittenTTS/releases/download/0.8.1/kittentts-0.8.1-py3-none-any.whl"
    Write-InstallLine "" Gray
    Write-InstallLine "  [STEP] engine" Yellow
    Write-InstallLine "  Installing KittenTTS + soundfile..." Gray
    Invoke-Uv add --project $engineDir $wheelUrl "soundfile"

    $scriptsDir = Join-Path $engineDir "scripts"
    $voicesDir = Join-Path $engineDir "voices"
    $outputDir = Join-Path $engineDir "output"
    New-Item -ItemType Directory -Force $scriptsDir, $voicesDir, $outputDir | Out-Null

    Copy-WrapperCommon -ScriptsDir $scriptsDir
    $srcWrapper = Join-Path $PSScriptRoot "engines/copyspeech-kitten.py"
    $dstWrapper = Join-Path $scriptsDir "copyspeech-kitten.py"
    Copy-Item $srcWrapper $dstWrapper -Force
    Write-InstallLine "  Wrapper installed: $dstWrapper" Gray
    Write-InstallLine "  [DONE] engine" Green

    $kittenVoices = @(
        @{ Id = "Rosie"; Label = "Rosie (female)" },
        @{ Id = "Bella"; Label = "Bella (female)" },
        @{ Id = "Luna"; Label = "Luna (female)" },
        @{ Id = "Kiki"; Label = "Kiki (female)" },
        @{ Id = "Jasper"; Label = "Jasper (male)" },
        @{ Id = "Bruno"; Label = "Bruno (male)" },
        @{ Id = "Hugo"; Label = "Hugo (male)" },
        @{ Id = "Leo"; Label = "Leo (male)" }
    )
    $chosenVoice = if ($RequestedVoices -and $RequestedVoices.Count -gt 0) { $RequestedVoices[0] } else { Select-VoiceFromMenu -Title "Pick a default KittenTTS voice" -Voices $kittenVoices -Default "Rosie" }

    if ($UseCuda) {
        Write-InstallLine "" Gray
        if (Add-CudaRuntime -EngineDir $engineDir) {
            Test-CudaSynthesis -EngineDir $engineDir -Wrapper $dstWrapper -Voice $chosenVoice | Out-Null
        }
    }

    if ($RunSmoke) {
        Write-InstallLine "" Gray
        Write-InstallLine "  Running smoke test (first run downloads the model)..." Yellow
        $testOut = Join-Path $outputDir "test.wav"
        Invoke-Uv run --project $engineDir python "$dstWrapper" --text "Hello from Kitten TTS" --voice $chosenVoice --output "$testOut"
        if (-not (Test-AudioFile -Path $testOut)) { throw "KittenTTS smoke test failed" }
    }

    $profileJson = @"
{
  "schema_version": 1,
  "id": "kitten-local",
  "name": "Kitten TTS (Local)",
  "engine": "local",
  "voice": "$chosenVoice",
  "speed": 1.0,
  "pitch": 1.0,
  "effects": { "enabled": false, "active_effect": "none" },
  "engine_options": {
    "engine": "local",
    "preset": "kitten-tts",
    "command": "uv",
    "args_template": ["run", "--project", "{engine_dir}/kitten", "python", "{engine_dir}/kitten/scripts/copyspeech-kitten.py", "--text-file", "{input}", "--voice", "{voice}", "--output", "{output}", "--model", "{model}", "--speed", "{speed}"]
  }
}
"@
    Write-EngineManifest -EngineDir $engineDir -VoicesInstalled ($kittenVoices.Id)
    Write-InstallLine "" Gray
    Write-InstallLine "  Kitten TTS installed at: $engineDir" Green
    Write-ProfileSnippet -Json $profileJson
}

function Install-KokoroEngine {
    param([switch]$ForceInstall, [switch]$UseCuda, [switch]$RunSmoke, [switch]$SkipDownload, [string[]]$RequestedVoices)

    Write-EngineBanner -Title "Kokoro TTS Installer"
    Ensure-Uv
    $effectiveForce = Get-EffectiveForce -Label "Kokoro" -ForceFlag:$ForceInstall -RequestedVoices $RequestedVoices

    $engineDir = Join-Path (Get-CopySpeechEngineRoot) "kokoro"
    $modelsDir = Join-Path $engineDir "models"
    $stash = $null
    if ($effectiveForce -and (Test-Path $modelsDir)) {
        $stash = Join-Path $env:TEMP "copyspeech-kokoro-models-$(Get-Random)"
        Move-Item $modelsDir $stash
    }
    New-EngineProject -EngineDir $engineDir -Force:$effectiveForce
    if ($stash) {
        Move-Item $stash $modelsDir
        Write-InstallLine "  Kept existing model files (no re-download)." Gray
    }

    Write-InstallLine "" Gray
    Write-InstallLine "  [STEP] engine" Yellow
    $engineOk = $true
    try {
        Write-InstallLine "  Installing Kokoro and its English caption frontend..." Gray
        Invoke-Uv add --project $engineDir "kokoro-onnx==0.6.1" "misaki[en]==0.9.4" "en-core-web-sm @ https://github.com/explosion/spacy-models/releases/download/en_core_web_sm-3.8.0/en_core_web_sm-3.8.0-py3-none-any.whl"
    } catch {
        Write-InstallLine "  [ERROR] engine (uv add failed: $_)" Red
        $engineOk = $false
    }

    $scriptsDir = Join-Path $engineDir "scripts"
    $outputDir = Join-Path $engineDir "output"
    New-Item -ItemType Directory -Force $scriptsDir, $outputDir, $modelsDir | Out-Null

    Copy-WrapperCommon -ScriptsDir $scriptsDir
    $srcWrapper = Join-Path $PSScriptRoot "engines/copyspeech-kokoro.py"
    $dstWrapper = Join-Path $scriptsDir "copyspeech-kokoro.py"
    Copy-Item $srcWrapper $dstWrapper -Force
    Write-InstallLine "  Wrapper installed: $dstWrapper" Gray
    if ($engineOk) { Write-InstallLine "  [DONE] engine" Green }

    $modelFile = Join-Path $modelsDir "kokoro-v1.0-duration.onnx"
    $voicesFile = Join-Path $modelsDir "voices-v1.0.bin"
    $voicesUrl = "https://github.com/nazdridoy/kokoro-tts/releases/download/v1.0.0/voices-v1.0.bin"
    $downloadTimeoutSec = 900

    if (-not $SkipDownload) {
        Write-InstallLine "  [STEP] model" Yellow
        $modelOk = $true
        foreach ($f in @(@{ Path = $voicesFile; Url = $voicesUrl; Label = "voices-v1.0.bin (~25 MB)" })) {
            if (Test-Path $f.Path) {
                Write-InstallLine "  Already present: $($f.Path)" Green
                continue
            }
            Write-InstallLine "  Downloading $($f.Label)..." Yellow
            $partial = $f.Path + ".download"
            try {
                Invoke-WebRequest -Uri $f.Url -OutFile $partial -UseBasicParsing -TimeoutSec $downloadTimeoutSec
                Move-Item -LiteralPath $partial -Destination $f.Path -Force
            } catch {
                Remove-Item -Force -ErrorAction SilentlyContinue $partial, $f.Path
                Write-InstallLine "  WARNING: download failed: $_" Red
                $modelOk = $false
            }
        }
        if ($engineOk -and -not (Test-Path $modelFile)) {
            $exportDir = Join-Path $modelsDir "native-export"
            New-Item -ItemType Directory -Force $exportDir | Out-Null
            $exportScript = Join-Path $exportDir "export.py"
            $exportConfig = Join-Path $exportDir "config.json"
            $checkpoint = Join-Path $exportDir "kokoro-v1_0.pth"
            $pendingModel = Join-Path $exportDir "kokoro-v1.0-duration.onnx"
            $checkpointBase = "https://huggingface.co/hexgrad/Kokoro-82M/resolve/f3ff3571791e39611d31c381e3a41a3af07b4987"
            try {
                foreach ($source in @(
                    @{ Path = $exportScript; Url = "https://raw.githubusercontent.com/thewh1teagle/kokoro-onnx/3596b26764286a7de9d90c363e988d50578918e5/scripts/export.py" },
                    @{ Path = $exportConfig; Url = "$checkpointBase/config.json" },
                    @{ Path = $checkpoint; Url = "$checkpointBase/kokoro-v1_0.pth" }
                )) {
                    if (-not (Test-Path $source.Path)) {
                        $partial = $source.Path + ".download"
                        Invoke-WebRequest -Uri $source.Url -OutFile $partial -UseBasicParsing -TimeoutSec $downloadTimeoutSec
                        Move-Item -LiteralPath $partial -Destination $source.Path -Force
                    }
                }
                Invoke-Uv run --no-project --python 3.12 --with "onnx==1.22.0" --with "onnxscript==0.7.2" --with "onnxruntime==1.29.0" --with "torch==2.14.0" --with "transformers==5.17.0" $exportScript --config $exportConfig --checkpoint $checkpoint --output $pendingModel
                Move-Item -LiteralPath $pendingModel -Destination $modelFile
            } catch {
                Write-InstallLine "  [ERROR] native caption model export: $_" Red
                $modelOk = $false
            }
        }
        if ($modelOk -and (Test-Path $modelFile) -and (Test-Path $voicesFile)) {
            Write-InstallLine "  [DONE] model" Green
        } else {
            Write-InstallLine "  [ERROR] model (one or more files missing)" Red
        }
    }

    $kokoroVoices = @(
        @{ Id = "af_heart"; Label = "Heart (American female, flagship)" },
        @{ Id = "af_bella"; Label = "Bella (American female)" },
        @{ Id = "af_nicole"; Label = "Nicole (American female)" },
        @{ Id = "af_sarah"; Label = "Sarah (American female)" },
        @{ Id = "am_adam"; Label = "Adam (American male)" },
        @{ Id = "am_michael"; Label = "Michael (American male)" },
        @{ Id = "bf_emma"; Label = "Emma (British female)" },
        @{ Id = "bm_george"; Label = "George (British male)" }
    )
    $chosenVoice = if ($RequestedVoices -and $RequestedVoices.Count -gt 0) { $RequestedVoices[0] } else { Select-VoiceFromMenu -Title "Pick a default Kokoro voice" -Voices $kokoroVoices -Default "af_heart" }
    $kokoroOk = $engineOk -and (Test-Path $modelFile) -and (Test-Path $voicesFile)

    if ($UseCuda -and $kokoroOk) {
        Write-InstallLine "" Gray
        if (Add-CudaRuntime -EngineDir $engineDir) {
            Test-CudaSynthesis -EngineDir $engineDir -Wrapper $dstWrapper -Voice $chosenVoice | Out-Null
        }
    }

    if ($RunSmoke -and $kokoroOk) {
        Write-InstallLine "" Gray
        Write-InstallLine "  [STEP] smoke" Yellow
        $testOut = Join-Path $outputDir "test.wav"
        Invoke-Uv run --project $engineDir python "$dstWrapper" --text "Hello from Kokoro" --voice $chosenVoice --output "$testOut"
        if (-not (Test-AudioFile -Path $testOut)) { throw "Kokoro smoke test failed" }
        Write-InstallLine "  [DONE] smoke" Green
    }

    $profileJson = @"
{
  "schema_version": 1,
  "id": "kokoro-local",
  "name": "Kokoro (Local)",
  "engine": "kokoro",
  "voice": "$chosenVoice",
  "speed": 1.0,
  "pitch": 1.0,
  "effects": { "enabled": false, "active_effect": "none" },
  "engine_options": { "engine": "kokoro", "cuda": false }
}
"@
    if ($kokoroOk) {
        Write-EngineManifest -EngineDir $engineDir -VoicesInstalled ($kokoroVoices.Id)
        Write-InstallLine "" Gray
        Write-InstallLine "  Kokoro installed at: $engineDir" Green
        Write-ProfileSnippet -Json $profileJson
    } else {
        throw "kokoro-onnx or model files missing - re-run without -SkipModelDownload"
    }
}

function Install-PiperEngine {
    param([switch]$ForceInstall, [switch]$UseCuda, [switch]$RunSmoke, [switch]$SkipDownload, [string[]]$RequestedVoices)

    Write-EngineBanner -Title "Piper TTS Installer"
    Ensure-Uv
    $effectiveForce = Get-EffectiveForce -Label "Piper" -ForceFlag:$ForceInstall -RequestedVoices $RequestedVoices

    $engineDir = Join-Path (Get-CopySpeechEngineRoot) "piper"
    New-EngineProject -EngineDir $engineDir -Force:$effectiveForce

    Write-InstallLine "" Gray
    Write-InstallLine "  Installing Piper..." Gray
    Invoke-Uv add --project $engineDir "piper-tts[alignment]==1.8.0"

    $scriptsDir = Join-Path $engineDir "scripts"
    $voicesDir = Join-Path $engineDir "voices"
    $outputDir = Join-Path $engineDir "output"
    New-Item -ItemType Directory -Force $scriptsDir, $voicesDir, $outputDir | Out-Null

    Copy-WrapperCommon -ScriptsDir $scriptsDir
    $srcWrapper = Join-Path $PSScriptRoot "engines/copyspeech-piper.py"
    $dstWrapper = Join-Path $scriptsDir "copyspeech-piper.py"
    Copy-Item $srcWrapper $dstWrapper -Force
    Write-InstallLine "  Wrapper installed: $dstWrapper" Gray

    $piperVoices = @(
        @{ Id = "en_US-amy-medium"; Label = "Amy (female, medium)" },
        @{ Id = "en_US-lessac-medium"; Label = "Lessac (female, medium)" },
        @{ Id = "en_US-ryan-medium"; Label = "Ryan (male, medium)" },
        @{ Id = "en_US-joe-medium"; Label = "Joe (male, medium)" },
        @{ Id = "en_US-libritts-medium"; Label = "LibriTTS (mixed, medium)" }
    )
    $voiceBaseUrl = "https://huggingface.co/rhasspy/piper-voices/resolve/v1.0.0/en/en_US"

    $existingModel = Get-ChildItem -Path $voicesDir -Filter "*.onnx" -ErrorAction SilentlyContinue | Select-Object -First 1
    $wantedVoices = @(if ($RequestedVoices -and $RequestedVoices.Count -gt 0) {
        $RequestedVoices
    } elseif ($SkipDownload -and $existingModel) {
        [IO.Path]::GetFileNameWithoutExtension($existingModel.Name)
    } else {
        Select-VoiceFromMenu -Title "Pick an English Piper voice" -Voices $piperVoices -Default "en_US-amy-medium"
    })
    $chosenVoice = $wantedVoices[0]

    $voiceFailures = 0
    foreach ($v in $wantedVoices) {
        $modelPath = Join-Path $voicesDir "$v.onnx"
        $configPath = Join-Path $voicesDir "$v.onnx.json"
        if ((Test-Path $modelPath) -and (Test-Path $configPath)) {
            Write-InstallLine "  [DONE] voice:$v (already present)" Green
            continue
        }
        if ($SkipDownload) {
            Write-InstallLine "  [ERROR] voice:$v (skipped, -SkipVoiceDownload)" Red
            $voiceFailures++
            continue
        }
        Write-InstallLine "  [STEP] voice:$v" Yellow
        $parts = $v -split "-"
        if ($parts.Count -ge 3) {
            $voiceName = $parts[1]
            $quality = $parts[2]
            $onnxUrl = "$voiceBaseUrl/$voiceName/$quality/$v.onnx"
            $jsonUrl = "$voiceBaseUrl/$voiceName/$quality/$v.onnx.json"
            Write-InstallLine "    -> $modelPath" Gray
            try {
                if (-not (Test-Path $modelPath)) { Invoke-WebRequest -Uri $onnxUrl -OutFile $modelPath -UseBasicParsing -TimeoutSec 900 }
                if (-not (Test-Path $configPath)) { Invoke-WebRequest -Uri $jsonUrl -OutFile $configPath -UseBasicParsing -TimeoutSec 900 }
                Write-InstallLine "  [DONE] voice:$v" Green
            } catch {
                Remove-Item -Force -ErrorAction SilentlyContinue $modelPath, $configPath
                Write-InstallLine "  [ERROR] voice:$v : $_" Red
                $voiceFailures++
            }
        } else {
            Write-InstallLine "  [ERROR] voice:$v (unrecognized id shape)" Red
            $voiceFailures++
        }
    }

    if ($UseCuda) {
        Write-InstallLine "" Gray
        if (Add-CudaRuntime -EngineDir $engineDir) {
            Test-CudaSynthesis -EngineDir $engineDir -Wrapper $dstWrapper -Voice $chosenVoice | Out-Null
        }
    }

    if ($RunSmoke) {
        $smokeModel = Join-Path $voicesDir "$chosenVoice.onnx"
        if (-not (Test-Path $smokeModel)) {
            Write-InstallLine "  Smoke test skipped: no .onnx model in $voicesDir" Yellow
        } else {
            $testOut = Join-Path $outputDir "test.wav"
            Invoke-Uv run --project $engineDir python "$dstWrapper" --text "Hello from Piper" --voice $chosenVoice --output "$testOut"
            if (-not (Test-AudioFile -Path $testOut)) { throw "Piper smoke test failed" }
        }
    }

    $profileJson = @"
{
  "schema_version": 1,
  "id": "piper-local",
  "name": "Piper (Local)",
  "engine": "piper",
  "voice": "$chosenVoice",
  "speed": 1.0,
  "pitch": 1.0,
  "effects": { "enabled": false, "active_effect": "none" },
  "engine_options": { "engine": "piper", "cuda": false }
}
"@
    $installedVoices = @(Get-ChildItem -Path $voicesDir -Filter "*.onnx" -ErrorAction SilentlyContinue | ForEach-Object { [IO.Path]::GetFileNameWithoutExtension($_.Name) })
    Write-EngineManifest -EngineDir $engineDir -VoicesInstalled $installedVoices

    if ($voiceFailures -gt 0) {
        throw "Piper: $voiceFailures voice download(s) failed"
    }
    Write-InstallLine "  [DONE] engine" Green
    Write-InstallLine "  Piper installed at: $engineDir" Green
    Write-ProfileSnippet -Json $profileJson
}

function Install-PocketEngine {
    param([switch]$ForceInstall, [switch]$UseCuda, [switch]$RunSmoke, [string[]]$RequestedVoices)

    Write-EngineBanner -Title "Pocket TTS Installer"
    Ensure-Uv
    $effectiveForce = Get-EffectiveForce -Label "Pocket" -ForceFlag:$ForceInstall -RequestedVoices $RequestedVoices

    $engineDir = Join-Path (Get-CopySpeechEngineRoot) "pocket"
    New-EngineProject -EngineDir $engineDir -Force:$effectiveForce

    Write-InstallLine "" Gray
    Write-InstallLine "  [STEP] engine" Yellow
    Write-InstallLine "  Installing pocket-tts..." Gray
    Invoke-Uv add --project $engineDir "pocket-tts"

    $scriptsDir = Join-Path $engineDir "scripts"
    $outputDir = Join-Path $engineDir "output"
    New-Item -ItemType Directory -Force $scriptsDir, $outputDir | Out-Null

    Copy-WrapperCommon -ScriptsDir $scriptsDir
    $srcWrapper = Join-Path $PSScriptRoot "engines/copyspeech-pocket.py"
    $dstWrapper = Join-Path $scriptsDir "copyspeech-pocket.py"
    Copy-Item $srcWrapper $dstWrapper -Force
    Write-InstallLine "  Wrapper installed: $dstWrapper" Gray
    Write-InstallLine "  [DONE] engine" Green

    $pocketVoices = @(
        @{ Id = "alba"; Label = "Alba (English, female)" },
        @{ Id = "anna"; Label = "Anna (English, female)" },
        @{ Id = "eve"; Label = "Eve (English, female)" },
        @{ Id = "jane"; Label = "Jane (English, female)" },
        @{ Id = "mary"; Label = "Mary (English, female)" },
        @{ Id = "charles"; Label = "Charles (English, male)" },
        @{ Id = "george"; Label = "George (English, male)" },
        @{ Id = "michael"; Label = "Michael (English, male)" },
        @{ Id = "paul"; Label = "Paul (English, male)" },
        @{ Id = "estelle"; Label = "Estelle (French, female)" },
        @{ Id = "lola"; Label = "Lola (Spanish, female)" },
        @{ Id = "giovanni"; Label = "Giovanni (Italian, male)" },
        @{ Id = "juergen"; Label = "Juergen (German, male)" },
        @{ Id = "rafael"; Label = "Rafael (Portuguese, male)" }
    )
    $chosenVoice = if ($RequestedVoices -and $RequestedVoices.Count -gt 0) { $RequestedVoices[0] } else { Select-VoiceFromMenu -Title "Pick a default Pocket voice" -Voices $pocketVoices -Default "alba" }

    if ($UseCuda) {
        Write-InstallLine "" Gray
        if (Add-CudaRuntime -EngineDir $engineDir -Runtime torch) {
            Test-CudaSynthesis -EngineDir $engineDir -Wrapper $dstWrapper -Voice $chosenVoice | Out-Null
        }
    }

    if ($RunSmoke) {
        Write-InstallLine "" Gray
        Write-InstallLine "  [STEP] smoke" Yellow
        $testOut = Join-Path $outputDir "test.wav"
        Invoke-Uv run --project $engineDir python "$dstWrapper" --text "Hello from Pocket TTS" --voice $chosenVoice --output "$testOut"
        if (-not (Test-AudioFile -Path $testOut)) { throw "Pocket smoke test failed" }
        Write-InstallLine "  [DONE] smoke" Green
    }

    $profileJson = @"
{
  "schema_version": 1,
  "id": "pocket-local",
  "name": "Pocket (Local)",
  "engine": "pocket",
  "voice": "$chosenVoice",
  "speed": 1.0,
  "pitch": 1.0,
  "effects": { "enabled": false, "active_effect": "none" },
  "engine_options": { "engine": "pocket", "cuda": false }
}
"@
    Write-EngineManifest -EngineDir $engineDir -VoicesInstalled ($pocketVoices.Id)
    Write-InstallLine "" Gray
    Write-InstallLine "  Pocket TTS installed at: $engineDir" Green
    Write-ProfileSnippet -Json $profileJson
}

function Install-QwenEngine {
    param([switch]$ForceInstall, [switch]$UseCuda, [switch]$RunSmoke, [string[]]$RequestedVoices)

    Write-EngineBanner -Title "Qwen3-TTS Installer"
    Ensure-Uv
    $effectiveForce = Get-EffectiveForce -Label "Qwen3-TTS" -ForceFlag:$ForceInstall -RequestedVoices $RequestedVoices

    $engineDir = Join-Path (Get-CopySpeechEngineRoot) "qwen"
    New-EngineProject -EngineDir $engineDir -Force:$effectiveForce

    Write-InstallLine "" Gray
    Write-InstallLine "  [STEP] engine" Yellow
    Write-InstallLine "  Installing qwen-tts + soundfile..." Gray
    Invoke-Uv add --project $engineDir "qwen-tts" "soundfile"

    $scriptsDir = Join-Path $engineDir "scripts"
    $outputDir = Join-Path $engineDir "output"
    New-Item -ItemType Directory -Force $scriptsDir, $outputDir | Out-Null
    Copy-WrapperCommon -ScriptsDir $scriptsDir
    $srcWrapper = Join-Path $PSScriptRoot "engines/copyspeech-qwen.py"
    $dstWrapper = Join-Path $scriptsDir "copyspeech-qwen.py"
    Copy-Item $srcWrapper $dstWrapper -Force
    Write-InstallLine "  Wrapper installed: $dstWrapper" Gray
    Write-InstallLine "  [DONE] engine" Green

    $qwenVoices = @(
        @{ Id = "Aiden"; Label = "Aiden (English male)" },
        @{ Id = "Ryan"; Label = "Ryan (English male)" },
        @{ Id = "Vivian"; Label = "Vivian (Chinese female)" },
        @{ Id = "Serena"; Label = "Serena (Chinese female)" },
        @{ Id = "Uncle_Fu"; Label = "Uncle Fu (Chinese male)" },
        @{ Id = "Dylan"; Label = "Dylan (Beijing male)" },
        @{ Id = "Eric"; Label = "Eric (Chengdu male)" },
        @{ Id = "Ono_Anna"; Label = "Ono Anna (Japanese female)" },
        @{ Id = "Sohee"; Label = "Sohee (Korean female)" }
    )
    $chosenVoice = if ($RequestedVoices -and $RequestedVoices.Count -gt 0) { $RequestedVoices[0] } else { Select-VoiceFromMenu -Title "Pick a default Qwen3-TTS voice" -Voices $qwenVoices -Default "Aiden" }

    if ($UseCuda) {
        Write-InstallLine "" Gray
        if (Add-CudaRuntime -EngineDir $engineDir -Runtime torch) {
            Test-CudaSynthesis -EngineDir $engineDir -Wrapper $dstWrapper -Voice $chosenVoice | Out-Null
        }
    }

    if ($RunSmoke) {
        Write-InstallLine "" Gray
        Write-InstallLine "  Running smoke test (first run downloads the model)..." Yellow
        $testOut = Join-Path $outputDir "test.wav"
        Invoke-Uv run --project $engineDir python "$dstWrapper" --text "Hello from Qwen3 TTS" --voice $chosenVoice --output "$testOut"
        if (-not (Test-AudioFile -Path $testOut)) { throw "Qwen3-TTS smoke test failed" }
    }

    Write-EngineManifest -EngineDir $engineDir -VoicesInstalled ($qwenVoices.Id)
    Write-InstallLine "" Gray
    Write-InstallLine "  Qwen3-TTS installed at: $engineDir" Green
}

function Install-TontaubeFlashEngine {
    param([switch]$ForceInstall, [switch]$UseCuda, [switch]$RunSmoke, [string[]]$RequestedVoices)

    Write-EngineBanner -Title "Tontaube Flash Installer"
    $arch = if ($env:PROCESSOR_ARCHITEW6432) { $env:PROCESSOR_ARCHITEW6432 } else { $env:PROCESSOR_ARCHITECTURE }
    if ($arch -ne "AMD64") {
        throw "Tontaube Flash needs Windows x86_64; this machine reports $arch."
    }

    Ensure-Uv
    $effectiveForce = Get-EffectiveForce -Label "Tontaube Flash" -ForceFlag:$ForceInstall -RequestedVoices $RequestedVoices

    $engineDir = Join-Path (Get-CopySpeechEngineRoot) "tontaube-flash"
    New-EngineProject -EngineDir $engineDir -Force:$effectiveForce -Python "3.12"
    Set-EnginePythonPin -EngineDir $engineDir -PythonVersion "3.12" -RequiresPython ">=3.12,<3.13"

    Write-InstallLine "" Gray
    Write-InstallLine "  [STEP] engine" Yellow
    Write-InstallLine "  Installing numpy (Python 3.12)..." Gray
    Invoke-Uv add --project $engineDir --python 3.12 "numpy>=1.26,<3"

    $scriptsDir = Join-Path $engineDir "scripts"
    $voicesDir = Join-Path $engineDir "voices"
    $outputDir = Join-Path $engineDir "output"
    New-Item -ItemType Directory -Force $scriptsDir, $voicesDir, $outputDir | Out-Null

    $srcDir = Join-Path $PSScriptRoot "engines"
    Write-InstallLine "  Downloading pinned assets (about 670 MB)..." Gray
    Invoke-Uv run --project $engineDir python (Join-Path $srcDir "tontaube_assets.py") --engine-dir $engineDir

    Copy-WrapperCommon -ScriptsDir $scriptsDir
    $dstWrapper = Join-Path $scriptsDir "copyspeech-tontaube-flash.py"
    Copy-Item (Join-Path $PSScriptRoot "engines/copyspeech-tontaube-flash.py") $dstWrapper -Force
    Copy-Item (Join-Path $PSScriptRoot "engines/tontaube_assets.py") (Join-Path $scriptsDir "tontaube_assets.py") -Force
    Write-InstallLine "  Wrapper installed: $dstWrapper" Gray
    Write-InstallLine "  [DONE] engine" Green

    $chosenVoice = "Marcus"
    if ($RunSmoke) {
        Write-InstallLine "" Gray
        Write-InstallLine "  Running smoke test (CPU)..." Yellow
        $testOut = Join-Path $outputDir "test.wav"
        Remove-Item -Force -ErrorAction SilentlyContinue $testOut
        Invoke-Uv run --project $engineDir python "$dstWrapper" --text "Hello from Tontaube Flash." --voice $chosenVoice --output "$testOut" --device cpu
        if (-not (Test-AudioFile -Path $testOut)) { throw "Tontaube Flash smoke test failed" }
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
    Write-EngineManifest -EngineDir $engineDir -VoicesInstalled @("Marcus")
    Write-InstallLine "" Gray
    Write-InstallLine "  Tontaube Flash installed at: $engineDir" Green
    Write-ProfileSnippet -Json $profileJson

    if ($UseCuda) {
        Write-InstallLine "" Gray
        Write-InstallLine "  [STEP] cuda" Yellow
        if (-not (Get-Command nvidia-smi -ErrorAction SilentlyContinue)) {
            Write-InstallLine "  nvidia-smi not found: an NVIDIA GPU and driver are required." Yellow
        }
        $cudaOk = $false
        $pyproject = Join-Path $engineDir "pyproject.toml"
        try {
            if ((Get-Content $pyproject -Raw) -notmatch 'pytorch-cu126') {
                Add-Content $pyproject "`n[[tool.uv.index]]`nname = `"pytorch-cu126`"`nurl = `"https://download.pytorch.org/whl/cu126`"`nexplicit = true`n"
                Add-Content $pyproject "`n[tool.uv.sources]`ntorch = { index = `"pytorch-cu126`" }`n"
            }
            Write-InstallLine "  Installing PyTorch 2.9.1+cu126, triton-windows, safetensors (about 3 GB)..." Gray
            Invoke-Uv add --project $engineDir --python 3.12 "torch==2.9.1+cu126" "triton-windows==3.5.1.post24" "safetensors==0.8.0"
            Write-InstallLine "  Downloading CUDA weights (about 700 MB)..." Gray
            Invoke-Uv run --project $engineDir python (Join-Path $srcDir "tontaube_assets.py") --engine-dir $engineDir --gpu
            Write-InstallLine "  Compiling kernels on first load takes about a minute..." Gray
            $cudaOk = (@(Test-CudaSynthesis -EngineDir $engineDir -Wrapper $dstWrapper -Voice $chosenVoice)[-1] -eq $true)
        } catch {
            Write-InstallLine "  [ERROR] cuda ($_)" Red
        }
        if (-not $cudaOk) {
            throw "CUDA setup FAILED. The CPU engine is installed and works."
        }
        Write-InstallLine "  [DONE] cuda" Green
    }
}

function Install-NeuttsEngine {
    param([switch]$ForceInstall, [switch]$RunSmoke, [switch]$SkipDownload, [string[]]$RequestedVoices)

    Write-EngineBanner -Title "NeuTTS Mini 1 Installer"
    Ensure-Uv
    $effectiveForce = Get-EffectiveForce -Label "NeuTTS Mini 1" -ForceFlag:$ForceInstall -RequestedVoices $RequestedVoices

    $engineDir = Join-Path (Get-CopySpeechEngineRoot) "neutts"
    New-EngineProject -EngineDir $engineDir -Force:$effectiveForce -Python "3.12"
    Set-EnginePythonPin -EngineDir $engineDir -PythonVersion "3.12" -RequiresPython ">=3.12,<3.14"

    $scriptsDir = Join-Path $engineDir "scripts"
    $outputDir = Join-Path $engineDir "output"
    $weightsDir = Join-Path $engineDir "weights"
    New-Item -ItemType Directory -Force $scriptsDir, $outputDir, $weightsDir | Out-Null

    Write-InstallLine "" Gray
    Write-InstallLine "  [STEP] engine" Yellow
    Write-InstallLine "  Installing neutts 2.1.0 (CPU runtime, no PyTorch, Python 3.12)..." Gray
    try {
        Invoke-Uv add --project $engineDir --python 3.12 "neutts==2.1.0"
    } catch {
        throw "engine (uv add failed): $_"
    }

    $weightsOk = $true
    if ($SkipDownload) {
        Write-InstallLine "  Skipping weight download (-SkipModelDownload)." Yellow
        if (-not (Test-Path (Join-Path $weightsDir "neutts-backbone-q8_0.gguf")) -or
            -not (Test-Path (Join-Path $weightsDir "neutts-decoder-q8_0.gguf"))) {
            $weightsOk = $false
        }
    } else {
        Write-InstallLine "  [STEP] weights" Yellow
        Write-InstallLine "  Downloading the pinned NeuTTS Mini 1 release (about 79 MB)." Gray
        Write-InstallLine "  The repo is gated: your Hugging Face account must have accepted its terms," Gray
        Write-InstallLine "  and you must be logged in (hf auth login) or have HF_TOKEN set." Gray
        try {
            Invoke-Uv run --project $engineDir python (Join-Path $PSScriptRoot "engines/fetch-neutts-weights.py") --dest $weightsDir
        } catch {
            Write-InstallLine "  [ERROR] weights (Hugging Face refused or the download failed)" Red
            Write-InstallLine "  Accept the terms at https://huggingface.co/neuphonic/neutts-mini-1, then" Yellow
            Write-InstallLine "  log in once with 'hf auth login' (or set HF_TOKEN) and re-run the installer." Yellow
            throw "weights"
        }
        Write-InstallLine "  [DONE] weights (sha256 verified)" Green
    }

    Copy-WrapperCommon -ScriptsDir $scriptsDir
    $dstWrapper = Join-Path $scriptsDir "copyspeech-neutts.py"
    Copy-Item (Join-Path $PSScriptRoot "engines/copyspeech-neutts.py") $dstWrapper -Force
    Write-InstallLine "  Wrapper installed: $dstWrapper" Gray
    Write-InstallLine "  [DONE] engine" Green

    $neuttsVoices = @(
        @{ Id = "Arthur"; Label = "Arthur (British male)" }
        @{ Id = "Nora"; Label = "Nora (American female)" }
    )
    $chosenVoice = if ($RequestedVoices -and $RequestedVoices.Count -gt 0) { $RequestedVoices[0] } else { Select-VoiceFromMenu -Title "Pick a default NeuTTS Mini 1 voice" -Voices $neuttsVoices -Default "Arthur" }

    if ($RunSmoke -and $weightsOk) {
        Write-InstallLine "" Gray
        Write-InstallLine "  [STEP] smoke" Yellow
        $testOut = Join-Path $outputDir "test.wav"
        Remove-Item -Force -ErrorAction SilentlyContinue $testOut
        Invoke-Uv run --project $engineDir python "$dstWrapper" --text "Hello from NeuTTS Mini." --voice $chosenVoice --output "$testOut"
        if (-not (Test-AudioFile -Path $testOut)) { throw "NeuTTS Mini 1 smoke test failed" }
        Write-InstallLine "  [DONE] smoke" Green
    }

    $profileJson = @"
{
  "schema_version": 1,
  "id": "neutts-local",
  "name": "NeuTTS Mini 1 (Local, English)",
  "engine": "neutts",
  "voice": "$chosenVoice",
  "speed": 1.0,
  "pitch": 1.0,
  "effects": { "enabled": false, "active_effect": "none" },
  "engine_options": { "engine": "neutts" }
}
"@
    if ($weightsOk) {
        Write-EngineManifest -EngineDir $engineDir -VoicesInstalled @("Arthur", "Nora")
        Write-InstallLine "" Gray
        Write-InstallLine "  NeuTTS Mini 1 installed at: $engineDir" Green
        Write-InstallLine "  License: NeuTTS Open License 1.1 (weights/LICENSE). Free research use and" Gray
        Write-InstallLine "  limited commercial use; large-revenue commercial deployments need a paid" Gray
        Write-InstallLine "  license from Neuphonic. Two built-in English voices, no voice cloning." Gray
        Write-ProfileSnippet -Json $profileJson
    } else {
        throw "engine (weights missing; re-run without -SkipModelDownload)"
    }
}

$exitCode = 0
try {
    $Voices = ConvertTo-VoiceIds $Voices
    if ([string]::IsNullOrWhiteSpace($Engine)) {
        $Engine = Select-ExtraEngine
    }
    switch ($Engine) {
        "kitten" { Install-KittenEngine -ForceInstall:$Force -UseCuda:$Cuda -RunSmoke:$SmokeTest -RequestedVoices $Voices }
        "kokoro" { Install-KokoroEngine -ForceInstall:$Force -UseCuda:$Cuda -RunSmoke:$SmokeTest -SkipDownload:$SkipModelDownload -RequestedVoices $Voices }
        "piper" { Install-PiperEngine -ForceInstall:$Force -UseCuda:$Cuda -RunSmoke:$SmokeTest -SkipDownload:$SkipVoiceDownload -RequestedVoices $Voices }
        "pocket" { Install-PocketEngine -ForceInstall:$Force -UseCuda:$Cuda -RunSmoke:$SmokeTest -RequestedVoices $Voices }
        "qwen" { Install-QwenEngine -ForceInstall:$Force -UseCuda:$Cuda -RunSmoke:$SmokeTest -RequestedVoices $Voices }
        "tontaube-flash" { Install-TontaubeFlashEngine -ForceInstall:$Force -UseCuda:$Cuda -RunSmoke:$SmokeTest -RequestedVoices $Voices }
        "neutts" { Install-NeuttsEngine -ForceInstall:$Force -RunSmoke:$SmokeTest -SkipDownload:$SkipModelDownload -RequestedVoices $Voices }
        default { throw "Unknown extra engine: $Engine" }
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
