# Development Setup Script for DenV
# Hot reloading dev environment - watches files and restarts services automatically

param(
    [switch]$SkipDocker,
    [switch]$BackendOnly,
    [switch]$FrontendOnly
)

# Color codes for output
$Colors = @{
    Info = "Cyan"
    Success = "Green"
    Warning = "Yellow"
    Error = "Red"
    Event = "Magenta"
}

function Write-Log {
    param($Message, $Type = "Info")
    $timestamp = Get-Date -Format "HH:mm:ss"
    Write-Host "[$timestamp] $Message" -ForegroundColor $Colors[$Type]
}

# Global process trackers
$script:serverProcess = $null
$script:frontendProcess = $null
$script:restartInProgress = $false
$script:lastServerRestart = [DateTime]::MinValue
$script:debounceMs = 500

function Stop-ServerProcess {
    if ($script:serverProcess -and !$script:serverProcess.HasExited) {
        Write-Log "Stopping server (PID: $($script:serverProcess.Id))..." "Warning"
        try {
            Stop-Process -Id $script:serverProcess.Id -Force -ErrorAction SilentlyContinue
            $script:serverProcess.WaitForExit(2000) | Out-Null
        } catch {}
        $script:serverProcess = $null
    }
}

function Stop-FrontendProcess {
    if ($script:frontendProcess -and !$script:frontendProcess.HasExited) {
        Write-Log "Stopping frontend (PID: $($script:frontendProcess.Id))..." "Warning"
        try {
            Stop-Process -Id $script:frontendProcess.Id -Force -ErrorAction SilentlyContinue
            $script:frontendProcess.WaitForExit(2000) | Out-Null
        } catch {}
        $script:frontendProcess = $null
    }
}

function Start-Server {
    Stop-ServerProcess

    # Debounce check
    $now = Get-Date
    $timeSinceLastRestart = ($now - $script:lastServerRestart).TotalMilliseconds
    if ($timeSinceLastRestart -lt $script:debounceMs) {
        Start-Sleep -Milliseconds ($script:debounceMs - $timeSinceLastRestart)
    }

    Write-Log "[START] Starting backend server..." "Success"
    $script:serverProcess = Start-Process -FilePath "bun" -ArgumentList "run", "index.ts" `
        -WorkingDirectory "$PSScriptRoot\server" -PassThru -NoNewWindow
    $script:lastServerRestart = Get-Date
    Write-Log "   Server running on PID: $($script:serverProcess.Id)" "Info"
}

function Start-Frontend {
    Stop-FrontendProcess
    Write-Log "[START] Starting frontend (Vite with HMR)..." "Success"
    $script:frontendProcess = Start-Process -FilePath "bun" -ArgumentList "run", "dev" `
        -WorkingDirectory "$PSScriptRoot\web" -PassThru -NoNewWindow
    Write-Log "   Frontend running on PID: $($script:frontendProcess.Id)" "Info"
}

function Start-DockerServices {
    if ($SkipDocker) {
        Write-Log "[SKIP] Skipping Docker startup (using existing services)" "Warning"
        return
    }
    Write-Log "[DOCKER] Starting PostgreSQL and Redis containers..." "Info"
    docker-compose up -d denv-db denv-redis
    Write-Log "[WAIT] Waiting for services to be ready..." "Warning"
    Start-Sleep -Seconds 5
    Write-Log "[OK] Docker services ready" "Success"
}

function Set-DevEnvironment {
    Write-Log "[ENV] Setting environment variables..." "Info"
    $env:PORT = "2809"
    $env:DATABASE_URL = "postgresql://denv:REDACTED_DB_PASSWORD@localhost:5432/denv"
    $env:SESSION_REDIS_URL = "redis://:REDACTED_REDIS_PASSWORD@localhost:6379"
    $env:SERVER_SECRET = "REDACTED_SERVER_SECRET"
    $env:DENV_SERVER_KEY = "REDACTED_SERVER_KEY"
    $env:CORS_ORIGIN = "http://localhost:5173"
    $env:NODE_ENV = "development"
    $env:COOKIE_SECURE = "false"
    $env:PUBLIC_REGISTRATION_ENABLED = "true"
    $env:LOG_LEVEL = "debug"
    $env:SMTP_HOST = "smtp.gmail.com"
    $env:SMTP_PORT = "587"
    $env:SMTP_USER = "durgeshwantreddy@gmail.com"
    $env:SMTP_PASS = "vvyd afec vqsh rykm"
    $env:SMTP_FROM = "durgeshwantreddy@gmail.com"
}

function Setup-FileWatchers {
    if ($FrontendOnly) { return }

    Write-Log "[WATCH] Setting up file watchers for hot reload..." "Info"

    # Server file watcher
    $serverWatcher = New-Object System.IO.FileSystemWatcher
    $serverWatcher.Path = "$PSScriptRoot\server\src"
    $serverWatcher.IncludeSubdirectories = $true
    $serverWatcher.Filter = "*.ts"
    $serverWatcher.NotifyFilter = [System.IO.NotifyFilters]::LastWrite -bor [System.IO.NotifyFilters]::FileName

    $serverAction = {
        $path = $Event.SourceEventArgs.FullPath
        $changeType = $Event.SourceEventArgs.ChangeType
        $timeStamp = Get-Date -Format "HH:mm:ss"
        Write-Host "[$timeStamp] [CHANGE] SERVER CHANGE DETECTED: $changeType in $(Split-Path $path -Leaf)" -ForegroundColor Magenta

        # Debounced restart
        if (!$script:restartInProgress) {
            $script:restartInProgress = $true
            Start-Sleep -Milliseconds 300
            Start-Server
            $script:restartInProgress = $false
        }
    }

    Register-ObjectEvent -InputObject $serverWatcher -EventName "Changed" -Action $serverAction | Out-Null
    Register-ObjectEvent -InputObject $serverWatcher -EventName "Created" -Action $serverAction | Out-Null
    Register-ObjectEvent -InputObject $serverWatcher -EventName "Renamed" -Action $serverAction | Out-Null

    # Watch server root files (index.ts, package.json)
    $serverRootWatcher = New-Object System.IO.FileSystemWatcher
    $serverRootWatcher.Path = "$PSScriptRoot\server"
    $serverRootWatcher.Filter = "*.ts"
    $serverRootWatcher.NotifyFilter = [System.IO.NotifyFilters]::LastWrite
    Register-ObjectEvent -InputObject $serverRootWatcher -EventName "Changed" -Action $serverAction | Out-Null

    $serverWatcher.EnableRaisingEvents = $true
    $serverRootWatcher.EnableRaisingEvents = $true

    Write-Log "   Watching: server/src/**/*.ts" "Info"
    Write-Log "   Watching: server/*.ts" "Info"
}

function Show-Banner {
    Write-Host ""
    Write-Host "+============================================================+" -ForegroundColor Cyan
    Write-Host "|         >> DenV Development Environment (HOT)              |" -ForegroundColor Cyan
    Write-Host "+============================================================+" -ForegroundColor Cyan
    Write-Host "|  Backend:  http://localhost:2809   (auto-restart on save)   |" -ForegroundColor Green
    Write-Host "|  Frontend: http://localhost:5173   (Vite HMR built-in)       |" -ForegroundColor Green
    Write-Host "+============================================================+" -ForegroundColor Cyan
    Write-Host "|  Hot Reload: Backend auto-restarts on .ts file changes       |" -ForegroundColor Yellow
    Write-Host "|              Frontend uses Vite's instant HMR                |" -ForegroundColor Yellow
    Write-Host "+============================================================+" -ForegroundColor Cyan
    Write-Host ""
    Write-Log "Press Ctrl+C or Ctrl+Break to stop all services" "Warning"
    Write-Host ""
}

function Cleanup {
    Write-Log "[STOP] Shutting down development environment..." "Error"
    Stop-ServerProcess
    Stop-FrontendProcess
    Get-EventSubscriber | Unregister-Event -ErrorAction SilentlyContinue
    Write-Log "[DONE] Cleanup complete" "Success"
    exit
}

# Handle Ctrl+C properly
$script:running = $true

function Stop-All {
    $script:running = $false
    Cleanup
}

# Register for PowerShell exit event
Register-EngineEvent -SourceIdentifier PowerShell.Exiting -Action { Stop-All } | Out-Null

# Also handle Ctrl+Break (Ctrl+C is handled by PowerShell.Exiting)
[Console]::TreatControlCAsInput = $false

# Main execution
Write-Log "[INIT] Starting DenV development environment with HOT RELOAD..." "Info"

try {
    Start-DockerServices
    Set-DevEnvironment

    if (!$FrontendOnly) {
        Start-Server
        Setup-FileWatchers
    }

    if (!$BackendOnly) {
        Start-Frontend
    }

    Show-Banner

    # Monitor processes
    while ($script:running) {
        # Check if processes are still running
        if (!$FrontendOnly -and $script:serverProcess -and $script:serverProcess.HasExited) {
            Write-Log "[WARN] Server process exited unexpectedly (code: $($script:serverProcess.ExitCode))" "Error"
            Write-Log "   Restarting in 2 seconds..." "Warning"
            Start-Sleep -Seconds 2
            Start-Server
        }

        if (!$BackendOnly -and $script:frontendProcess -and $script:frontendProcess.HasExited) {
            Write-Log "[WARN] Frontend process exited unexpectedly (code: $($script:frontendProcess.ExitCode))" "Error"
            Write-Log "   Restarting in 2 seconds..." "Warning"
            Start-Sleep -Seconds 2
            Start-Frontend
        }

        Start-Sleep -Milliseconds 500
    }
}
catch {
    Write-Log "[ERROR] $_" "Error"
}
finally {
    Cleanup
}
