#Requires -Version 5.1
<#
.SYNOPSIS
    Shared helpers for CopySpeech uv-based engine installers.

.PROGRESS-MARKERS
    Installers emit three machine-parseable line prefixes so the CopySpeech
    frontend can track state transitions through either stdout or -LogFile:
        [STEP] <name>   - a phase started (name = 'voice:<id>' for per-voice
                          Piper downloads, or 'uv'/'engine'/'model' for shared steps)
        [DONE] <name>   - a phase completed
        [ERROR] <name>  - a phase failed (trailing ': <detail>' optional)
    One more line goes to -LogFile only, written by Write-InstallExitMarker:
        [EXIT] <code>   - the run's final exit code, written before any pause

.DESCRIPTION
    Dot-source this file from an engine installer:
        . "$PSScriptRoot/lib/copyspeech-engine-install.ps1"
#>

$script:CopySpeechLogFile = $env:COPYSPEECH_INSTALL_LOG

function Set-InstallLogFile {
    param([string]$Path)
    if (-not [string]::IsNullOrWhiteSpace($Path)) {
        $dir = Split-Path -Parent $Path
        if ($dir -and -not (Test-Path $dir)) {
            New-Item -ItemType Directory -Force $dir | Out-Null
        }
        $script:CopySpeechLogFile = $Path
    }
}

# Write one line to console AND append it to the app's log file when set.
# Never throws on log-file I/O so console progress never breaks.
function Write-InstallLine {
    param(
        [Parameter(Mandatory)][AllowEmptyString()][string]$Message,
        [ConsoleColor]$Color = [ConsoleColor]::Gray
    )
    Write-Host $Message -ForegroundColor $Color
    if (-not [string]::IsNullOrWhiteSpace($script:CopySpeechLogFile)) {
        try {
            $utf8NoBom = New-Object System.Text.UTF8Encoding($false)
            [System.IO.File]::AppendAllText($script:CopySpeechLogFile, "$Message`r`n", $utf8NoBom)
        } catch {
            # Best-effort mirror to UI log file; console output already succeeded.
        }
    }
}

# Candidate directories where uv.exe can live on Windows.
# Keep in step with uv_candidates_in() in src-tauri/src/commands/install.rs
# and get_expanded_path() in src-tauri/src/tts/cli.rs.
function Get-UvCandidateDirs {
    $dirs = @(
        (Join-Path $env:USERPROFILE ".local\bin"),              # Astral install script
        (Join-Path $env:LOCALAPPDATA "Microsoft\WinGet\Links"), # winget shim
        (Join-Path $env:LOCALAPPDATA "Programs\uv"),            # winget portable / user install
        (Join-Path $env:USERPROFILE "scoop\shims")              # Scoop default shims
    )
    if ($env:SCOOP) {
        $scoopShims = Join-Path $env:SCOOP "shims"
        if ($dirs -notcontains $scoopShims) {
            $dirs += $scoopShims
        }
    }
    return $dirs
}

# Add uv's standard install locations to this process's PATH when uv.exe is present.
function Add-UvToPath {
    $currentParts = @($env:PATH -split ';' | Where-Object { $_ } | ForEach-Object { $_.TrimEnd('\') })
    foreach ($dir in (Get-UvCandidateDirs)) {
        $norm = $dir.TrimEnd('\')
        if ((Test-Path (Join-Path $dir "uv.exe")) -and ($currentParts -notcontains $norm)) {
            $env:PATH = "$dir;$env:PATH"
            $currentParts = @($norm) + $currentParts
            Write-InstallLine "  Added to PATH for this run: $dir" Gray
        }
    }
}

# Run `<exe> --version`. Returns @{ Ok; Text }: the version line when uv runs,
# else the reason it does not. Never throws.
# A file named uv is not proof that uv runs. A Scoop shim can stay on PATH after
# its target stops starting. It then prints "Shim: Could not create process..."
# to stderr, writes nothing to stdout, and exits 1.
function Test-UvRuns {
    param([Parameter(Mandatory)][string]$Exe)
    # Windows PowerShell 5.1 turns native stderr into a terminating error under "Stop".
    $prevEAP = $ErrorActionPreference
    $ErrorActionPreference = "Continue"
    try {
        $lines = @(& $Exe --version 2>&1 | ForEach-Object { "$_".Trim() } | Where-Object { $_ })
        $code = $LASTEXITCODE
    } catch {
        return [pscustomobject]@{ Ok = $false; Text = $_.Exception.Message }
    } finally {
        $ErrorActionPreference = $prevEAP
    }
    if ($code -eq 0 -and $lines.Count -gt 0) {
        return [pscustomobject]@{ Ok = $true; Text = $lines[0] }
    }
    $reason = if ($lines.Count -gt 0) { $lines -join " " } else { "no output" }
    return [pscustomobject]@{ Ok = $false; Text = "exit code $code, $reason" }
}

# Every uv a shell can start: the uv files on PATH in PATH order, then the known folders.
function Get-UvExeCandidates {
    $paths = @(Get-Command uv -All -CommandType Application -ErrorAction SilentlyContinue |
        ForEach-Object { $_.Source })
    foreach ($dir in (Get-UvCandidateDirs)) {
        $exe = Join-Path $dir "uv.exe"
        if (Test-Path $exe) { $paths += $exe }
    }
    $seen = @{}
    foreach ($p in $paths) {
        if (-not $seen.ContainsKey($p.ToLowerInvariant())) {
            $seen[$p.ToLowerInvariant()] = $true
            $p
        }
    }
}

# Put one folder first on this process's PATH, so a bare `uv` resolves there.
function Set-FirstOnPath {
    param([Parameter(Mandatory)][string]$Dir)
    $norm = $Dir.TrimEnd('\')
    $rest = @($env:PATH -split ';' | Where-Object { $_ -and ($_.TrimEnd('\') -ne $norm) })
    $env:PATH = (@($Dir) + $rest) -join ';'
}

# Find the first uv that runs and make a bare `uv` resolve to it.
# Returns @{ Exe; Version }, or $null when no uv runs. Skipped uv files are logged.
function Find-WorkingUv {
    foreach ($exe in @(Get-UvExeCandidates)) {
        $result = Test-UvRuns -Exe $exe
        if ($result.Ok) {
            Set-FirstOnPath -Dir (Split-Path -Parent $exe)
            return [pscustomobject]@{ Exe = $exe; Version = $result.Text }
        }
        Write-InstallLine "  Skipping $exe (it does not run): $($result.Text)" Yellow
    }
    return $null
}

# Ensure uv is installed, auto-installing it on fresh Windows 11 when missing.
# Throws on failure instead of calling `exit` so top-level try/finally pause runs.
function Ensure-Uv {
    param([switch]$ForceReinstall)

    if (-not $ForceReinstall) {
        $uv = Find-WorkingUv
        if ($uv) {
            Write-InstallLine "  Found uv: $($uv.Version) at $($uv.Exe)" Green
            return
        }
    }

    Write-InstallLine "" Gray
    Write-InstallLine "  [STEP] uv" Yellow
    Write-InstallLine "  No working uv found. Installing uv automatically..." Gray

    # Force TLS 1.2+ for Invoke-WebRequest in Windows PowerShell 5.1.
    try {
        [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12
    } catch {}

    # 1. Try Astral's official installer first (fast and avoids winget stalls on fresh Win11).
    $astralScript = Join-Path $env:TEMP ("copyspeech-install-uv-{0}.ps1" -f [System.Diagnostics.Process]::GetCurrentProcess().Id)
    try {
        Write-InstallLine "  Downloading official Astral uv installer..." Gray
        Invoke-WebRequest -Uri "https://astral.sh/uv/install.ps1" -OutFile $astralScript -UseBasicParsing -TimeoutSec 120
        & powershell.exe -NoProfile -ExecutionPolicy Bypass -File $astralScript
        if ($LASTEXITCODE -ne 0) {
            Write-InstallLine "  Astral installer exited with code $LASTEXITCODE." Yellow
        }
    } catch {
        Write-InstallLine "  Astral installer failed: $_" Yellow
    } finally {
        Remove-Item -Force -ErrorAction SilentlyContinue $astralScript
    }

    $uv = Find-WorkingUv
    if ($uv) {
        Write-InstallLine "  uv installed: $($uv.Version) at $($uv.Exe)" Green
        Write-InstallLine "  [DONE] uv" Green
        return
    }

    # 2. Fallback to winget when available.
    $winget = Get-Command winget -ErrorAction SilentlyContinue
    if ($winget) {
        Write-InstallLine "  Trying winget fallback (astral-sh.uv)..." Gray
        $prevEAP = $ErrorActionPreference
        $ErrorActionPreference = "Continue"
        try {
            & winget install --id astral-sh.uv --exact --accept-package-agreements --accept-source-agreements --silent --disable-interactivity
        } catch {}
        $ErrorActionPreference = $prevEAP
        $uv = Find-WorkingUv
        if ($uv) {
            Write-InstallLine "  uv installed via winget: $($uv.Version) at $($uv.Exe)" Green
            Write-InstallLine "  [DONE] uv" Green
            return
        }
    }

    Write-InstallLine "  [ERROR] uv: automatic installation failed." Red
    Write-InstallLine "  Install uv manually from https://docs.astral.sh/uv/ or via Scoop ('scoop install uv') and retry." Gray
    throw "uv is not installed and automatic installation failed."
}

# Require uv on PATH (auto-installs if missing so fresh Win11 installs work out of the box).
function Require-Uv {
    Ensure-Uv
}

# %LOCALAPPDATA%\CopySpeech\engines  (matches the {engine_dir} placeholder).
function Get-CopySpeechEngineRoot {
    return Join-Path $env:LOCALAPPDATA "CopySpeech\engines"
}

# Pin an engine project to an explicit Python version (e.g. 3.12) so newer host
# Pythons like 3.15 do not break wheels such as onnxruntime or quickjs.
function Set-EnginePythonPin {
    param(
        [Parameter(Mandatory)][string]$EngineDir,
        [Parameter(Mandatory)][string]$PythonVersion,
        [string]$RequiresPython = ">=3.12,<3.14"
    )
    Write-InstallLine "  Ensuring Python $PythonVersion via uv..." Gray
    Invoke-Uv python install $PythonVersion

    $pyproject = Join-Path $EngineDir "pyproject.toml"
    if (Test-Path $pyproject) {
        $content = Get-Content $pyproject -Raw
        if ($content -match '(?m)^requires-python\s*=') {
            $content = $content -replace '(?m)^requires-python\s*=.*', "requires-python = `"$RequiresPython`""
        } else {
            $content = $content + "`nrequires-python = `"$RequiresPython`"`n"
        }
        $utf8NoBom = New-Object System.Text.UTF8Encoding($false)
        [System.IO.File]::WriteAllText($pyproject, $content, $utf8NoBom)
    }

    $pyVerFile = Join-Path $EngineDir ".python-version"
    $utf8NoBom = New-Object System.Text.UTF8Encoding($false)
    [System.IO.File]::WriteAllText($pyVerFile, "$PythonVersion`n", $utf8NoBom)
}

# Create (or reset with -Force) a uv project directory for one engine.
# If a previous run failed before manifest.json was written, reset the broken
# uv metadata (.venv, pyproject.toml, uv.lock, .python-version) while preserving
# already-downloaded models/weights/voices directories.
function New-EngineProject {
    param(
        [Parameter(Mandatory)][string]$EngineDir,
        [switch]$Force,
        [string]$Python = ""
    )
    if ((Test-Path $EngineDir) -and $Force) {
        Write-InstallLine "  Removing existing engine dir (-Force): $EngineDir" Yellow
        Remove-Item -Recurse -Force $EngineDir
    } elseif ((Test-Path (Join-Path $EngineDir "pyproject.toml")) -and -not (Test-Path (Join-Path $EngineDir "manifest.json"))) {
        Write-InstallLine "  Detected incomplete previous install; resetting project environment..." Yellow
        foreach ($leaf in @(".venv", "pyproject.toml", "uv.lock", ".python-version")) {
            $p = Join-Path $EngineDir $leaf
            if (Test-Path $p) { Remove-Item -Recurse -Force $p }
        }
    }

    if (-not (Test-Path $EngineDir)) {
        New-Item -ItemType Directory -Force $EngineDir | Out-Null
        Write-InstallLine "  Created: $EngineDir" Gray
    }
    if (-not (Test-Path (Join-Path $EngineDir "pyproject.toml"))) {
        $projectName = "copyspeech-$(Split-Path $EngineDir -Leaf)"
        $initArgs = @("init", "--bare", "--name", $projectName)
        if ($Python) {
            $initArgs += @("--python", $Python)
        }
        $initArgs += $EngineDir
        Write-InstallLine "  Running: uv $($initArgs -join ' ')" Gray
        & uv @initArgs
        if ($LASTEXITCODE -ne 0) {
            throw "uv init exited with code $LASTEXITCODE"
        }
    }
}

# Run uv, echoing the exact command. Throws on non-zero exit.
function Invoke-Uv {
    param([Parameter(ValueFromRemainingArguments)][string[]]$Args)
    Write-InstallLine "  > uv $($Args -join ' ')" DarkGray
    & uv @Args
    if ($LASTEXITCODE -ne 0) {
        throw "uv exited with code $LASTEXITCODE"
    }
}

# Install the GPU inference runtime into one engine's uv project.
function Add-CudaRuntime {
    param(
        [Parameter(Mandatory)][string]$EngineDir,
        [ValidateSet("onnx", "torch")][string]$Runtime = "onnx"
    )
    Write-InstallLine "  [STEP] cuda" Yellow
    try {
        if ($Runtime -eq "torch") {
            $pyproject = Join-Path $EngineDir "pyproject.toml"
            if (Test-Path $pyproject) {
                $content = Get-Content $pyproject -Raw
                if ($content -notmatch 'pytorch-cu126') {
                    Add-Content $pyproject "`n[[tool.uv.index]]`nname = `"pytorch-cu126`"`nurl = `"https://download.pytorch.org/whl/cu126`"`nexplicit = true`n"
                    $content = Get-Content $pyproject -Raw
                }
                if ($content -notmatch '\[tool\.uv\.sources\]') {
                    Add-Content $pyproject "`n[tool.uv.sources]`ntorch = { index = `"pytorch-cu126`" }`ntorchaudio = { index = `"pytorch-cu126`" }`n"
                } else {
                    if ($content -notmatch 'torch.*pytorch-cu126') {
                        $content = $content -replace '(\[tool\.uv\.sources\])', "`$1`ntorch = { index = `"pytorch-cu126`" }"
                    }
                    if ($content -notmatch 'torchaudio.*pytorch-cu126') {
                        $content = $content -replace '(\[tool\.uv\.sources\])', "`$1`ntorchaudio = { index = `"pytorch-cu126`" }"
                    }
                    Set-Content $pyproject $content -Encoding utf8
                }
            }
            Invoke-Uv add --project $EngineDir "torch==2.8.0" "torchaudio==2.8.0"
        } else {
            $pyproject = Join-Path $EngineDir "pyproject.toml"
            $content = Get-Content $pyproject -Raw
            if ($content -notmatch 'exclude-dependencies') {
                if ($content -match '(?m)^\[tool\.uv\]\s*$') {
                    $content = $content -replace '(?m)^(\[tool\.uv\])\s*$', "`$1`nexclude-dependencies = [`"onnxruntime`"]"
                    Set-Content $pyproject $content -Encoding utf8
                } else {
                    Add-Content $pyproject "`n[tool.uv]`nexclude-dependencies = [`"onnxruntime`"]`n"
                }
            }
            Invoke-Uv add --project $EngineDir "onnxruntime-gpu==1.30.0" `
                "nvidia-cuda-runtime==13.0.96" "nvidia-cuda-nvrtc==13.0.88" `
                "nvidia-cudnn-cu13==9.24.0.43" "nvidia-cublas==13.1.1.3" `
                "nvidia-cufft==12.0.0.61"
            Invoke-Uv sync --project $EngineDir --reinstall-package onnxruntime-gpu
        }
    } catch {
        Write-InstallLine "  [ERROR] cuda ($_)" Red
        return $false
    }
    Write-InstallLine "  [DONE] cuda" Green
    return $true
}

# Prove the GPU actually works by synthesizing with --device cuda.
function Test-CudaSynthesis {
    param(
        [Parameter(Mandatory)][string]$EngineDir,
        [Parameter(Mandatory)][string]$Wrapper,
        [Parameter(Mandatory)][string]$Voice
    )
    Write-InstallLine "  [STEP] cuda-check" Yellow
    $out = Join-Path $EngineDir "output/cuda-check.wav"
    New-Item -ItemType Directory -Force (Split-Path $out) | Out-Null
    Remove-Item -Force -ErrorAction SilentlyContinue $out
    try {
        Invoke-Uv run --project $EngineDir python "$Wrapper" `
            --text "GPU check" --voice $Voice --output "$out" --device cuda
    } catch {
        Write-InstallLine "  [ERROR] cuda-check ($_)" Red
        Write-InstallLine "  GPU synthesis failed; the engine still works on CPU." Yellow
        return $false
    }
    if (-not (Test-AudioFile -Path $out)) {
        Write-InstallLine "  [ERROR] cuda-check (no audio produced)" Red
        return $false
    }
    Write-InstallLine "  [DONE] cuda-check" Green
    Write-InstallLine "  Enable 'GPU acceleration' in this engine's settings to use it." Gray
    return $true
}

# Validate that a synthesis smoke test produced a non-empty WAV.
function Test-AudioFile {
    param([Parameter(Mandatory)][string]$Path)
    if (-not (Test-Path $Path)) {
        Write-InstallLine "  ERROR: expected audio file not found: $Path" Red
        return $false
    }
    $size = (Get-Item $Path).Length
    if ($size -le 44) {
        Write-InstallLine "  ERROR: audio file is empty/too small ($size bytes): $Path" Red
        return $false
    }
    Write-InstallLine "  OK: audio file $Path ($size bytes)" Green
    return $true
}

# Write %LOCALAPPDATA%\CopySpeech\engines\<engine>\manifest.json recording installed voices.
function Write-EngineManifest {
    param(
        [Parameter(Mandatory)][string]$EngineDir,
        [Parameter(Mandatory)][AllowEmptyCollection()][string[]]$VoicesInstalled,
        [string]$Version = "1.0"
    )
    $manifest = [ordered]@{
        version          = $Version
        voices_installed = @($VoicesInstalled)
        installed_at     = (Get-Date).ToString("o")
    }
    $manifestPath = Join-Path $EngineDir "manifest.json"
    $manifest | ConvertTo-Json -Depth 5 | Set-Content -Path $manifestPath -Encoding utf8
    Write-InstallLine "  [DONE] manifest ($($manifest.voices_installed.Count) voices)" Green
}

# -- CLI chrome (shared banner, prompt, and external console pause) ----------

function Test-NonInteractive {
    return ($env:COPYSPEECH_NONINTERACTIVE -eq "1")
}

function Write-EngineBanner {
    param([Parameter(Mandatory)][string]$Title)
    $bar = "=" * 40
    Write-Host "" -ForegroundColor Magenta
    Write-Host "  $bar" -ForegroundColor Magenta
    Write-Host "  |  $Title$(" " * [Math]::Max(1, 37 - $Title.Length))|" -ForegroundColor Magenta
    Write-Host "  $bar" -ForegroundColor Magenta
    Write-Host "" -ForegroundColor Magenta
}

function Get-Confirmation {
    param(
        [Parameter(Mandatory)][string]$Prompt,
        [switch]$DefaultYes
    )
    $default = if ($DefaultYes) { "Y" } else { "N" }
    if (Test-NonInteractive) { return [bool]$DefaultYes }
    Write-Host "  $Prompt" -ForegroundColor Yellow
    $answer = Read-Host "  Proceed? (y/N) [$default]"
    if ([string]::IsNullOrWhiteSpace($answer)) { $answer = $default }
    return $answer.Trim().ToUpperInvariant() -eq "Y"
}

function ConvertTo-VoiceIds {
    param([string[]]$Voices)
    return ,@($Voices -split ',' | ForEach-Object { $_.Trim() } | Where-Object { $_ })
}

function Select-VoiceFromMenu {
    param(
        [Parameter(Mandatory)][string]$Title,
        [Parameter(Mandatory)]$Voices,
        [string]$Default
    )
    if ($Voices.Count -eq 1) { return $Voices[0].Id }

    $defaultId = if ($Default) { $Default } else { $Voices[0].Id }
    if (Test-NonInteractive) { return $defaultId }
    Write-Host ""
    Write-Host "  $Title" -ForegroundColor Cyan
    for ($i = 0; $i -lt $Voices.Count; $i++) {
        $v = $Voices[$i]
        $marker = if ($v.Id -eq $defaultId) { " (default)" } else { "" }
        Write-Host ("    {0,2}. {1} - {2}{3}" -f ($i + 1), $v.Id, $v.Label, $marker) -ForegroundColor Gray
    }
    do {
        $choice = Read-Host "  Pick a voice [1-$($Voices.Count)]"
        if ([string]::IsNullOrWhiteSpace($choice)) { return $defaultId }
        $idx = 0
        if ([int]::TryParse($choice.Trim(), [ref]$idx) -and $idx -ge 1 -and $idx -le $Voices.Count) {
            return $Voices[$idx - 1].Id
        }
        Write-Host "  Invalid choice; try again." -ForegroundColor Red
    } while ($true)
}

function Write-ProfileSnippet {
    param([Parameter(Mandatory)][string]$Json)
    Write-Host ""
    Write-Host "  Paste this into a CopySpeech profile (Engine settings -> Import):" -ForegroundColor Cyan
    Write-Host "  ----------------------------------------------------------------" -ForegroundColor DarkGray
    $Json -split "`n" | ForEach-Object { Write-Host "  $_" -ForegroundColor Gray }
    Write-Host "  ----------------------------------------------------------------" -ForegroundColor DarkGray
    Write-Host ""
}

# Record the run's final exit code in -LogFile, before any pause. The app settles
# the run on this line. A visible console stays open after the work ends, so
# process exit alone would leave the app waiting for a key press.
function Write-InstallExitMarker {
    param([int]$ExitCode = 0)
    if (-not [string]::IsNullOrWhiteSpace($script:CopySpeechLogFile)) {
        try {
            $utf8NoBom = New-Object System.Text.UTF8Encoding($false)
            [System.IO.File]::AppendAllText($script:CopySpeechLogFile, "[EXIT] $ExitCode`r`n", $utf8NoBom)
        } catch {
            # Best-effort: the app falls back to the process exit code.
        }
    }
}

# Pause at the end of an external console installer run so the user can read the outcome.
function Invoke-PauseOnExit {
    param([int]$ExitCode = 0)
    Write-Host ""
    if ($ExitCode -eq 0) {
        Write-Host "  Installer completed successfully." -ForegroundColor Green
    } else {
        Write-Host "  Installer failed (exit code $ExitCode)." -ForegroundColor Red
    }
    Write-Host "  Press any key to close this window..." -ForegroundColor Cyan
    try {
        [void]$Host.UI.RawUI.ReadKey("NoEcho,IncludeKeyDown")
    } catch {
        [void](Read-Host "  Press Enter to close this window")
    }
}
