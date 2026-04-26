$ErrorActionPreference = "Stop"

$InstallDir = if ($env:DENV_INSTALL_DIR) { $env:DENV_INSTALL_DIR } else { "$HOME\.denv\bin" }
$BinaryName = "denv.exe"
$SourceDir = Split-Path -Parent $MyInvocation.MyCommand.Path

Write-Host "Installing DenV CLI to $InstallDir..." -ForegroundColor Cyan

if (-not (Test-Path $InstallDir)) {
    New-Item -ItemType Directory -Path $InstallDir -Force | Out-Null
}

$PlatformBinary = $null

$BinDir = Join-Path $SourceDir "bin"
if (Test-Path $BinDir) {
    $OsArch = if ($env:PROCESSOR_ARCHITECTURE -eq "AMD64") { "x64" } else { "arm64" }
    $OsName = if ($IsWindows) { "windows" } else { "linux" }

    $PossibleBinaries = @(
        "denv-$OsName-$OsArch.exe",
        "denv-windows-x64.exe"
    )

    foreach ($binary in $PossibleBinaries) {
        $binaryPath = Join-Path $BinDir $binary
        if (Test-Path $binaryPath) {
            $PlatformBinary = $binaryPath
            break
        }
    }
}

if ($PlatformBinary) {
    Copy-Item $PlatformBinary (Join-Path $InstallDir $BinaryName) -Force
    Write-Host "Copied binary to $InstallDir\$BinaryName" -ForegroundColor Green
} else {
    $SourceTs = Join-Path $SourceDir "index.ts"
    if (Test-Path $SourceTs) {
        Copy-Item $SourceTs (Join-Path $InstallDir "denv") -Force
        Write-Host "Copied source to $InstallDir\denv (requires Bun)" -ForegroundColor Yellow
        Write-Host "Ensure Bun is installed: https://bun.sh" -ForegroundColor Yellow
    } else {
        Write-Host "No binary or source found in $SourceDir" -ForegroundColor Red
        exit 1
    }
}

$UserPath = [Environment]::GetEnvironmentVariable("Path", "User")
if ($UserPath -notlike "*$InstallDir*") {
    [Environment]::SetEnvironmentVariable("Path", "$InstallDir;$UserPath", "User")
    Write-Host "Added $InstallDir to PATH" -ForegroundColor Green
    Write-Host "Please restart your terminal or run: refreshenv (if using Chocolatey)" -ForegroundColor Yellow
} else {
    Write-Host "$InstallDir already in PATH" -ForegroundColor Gray
}

$ProfileDir = Split-Path $PROFILE -Parent
$CompletionDir = Join-Path $ProfileDir "denv-completions"
if (-not (Test-Path $CompletionDir)) {
    New-Item -ItemType Directory -Path $CompletionDir -Force | Out-Null
}

Write-Host ""
Write-Host "Installation complete!" -ForegroundColor Green
Write-Host "Run 'denv --version' to verify."
Write-Host ""
Write-Host "To enable PowerShell completion, run:" -ForegroundColor Cyan
Write-Host "  denv completion install"
