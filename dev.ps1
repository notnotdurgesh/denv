# Development Setup Script for DenV
# Starts PostgreSQL and Redis in Docker, then runs server in dev mode

Write-Host "Starting DenV development environment..." -ForegroundColor Green

# Start PostgreSQL and Redis in Docker
Write-Host "Starting PostgreSQL and Redis containers..." -ForegroundColor Yellow
docker-compose up -d denv-db denv-redis

# Wait for services to be ready
Write-Host "Waiting for services to be ready..." -ForegroundColor Yellow
Start-Sleep -Seconds 5

# Set environment variables for dev mode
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

# SMTP configuration for email invitations
$env:SMTP_HOST = "smtp.gmail.com"
$env:SMTP_PORT = "587"
$env:SMTP_USER = "durgeshwantreddy@gmail.com"
$env:SMTP_PASS = "vvyd afec vqsh rykm"
$env:SMTP_FROM = "durgeshwantreddy@gmail.com"

Write-Host "Environment variables set for development mode" -ForegroundColor Green
Write-Host "Starting server in dev mode..." -ForegroundColor Yellow

# Start server in dev mode (in background)
$serverProcess = Start-Process -FilePath "bun" -ArgumentList "run", "index.ts" -WorkingDirectory "$PSScriptRoot\server" -PassThru -NoNewWindow

Write-Host "Server started (PID: $($serverProcess.Id))" -ForegroundColor Green
Write-Host "Starting frontend in dev mode..." -ForegroundColor Yellow

# Start frontend in dev mode (in background)
$frontendProcess = Start-Process -FilePath "bun" -ArgumentList "run", "dev" -WorkingDirectory "$PSScriptRoot\web" -PassThru -NoNewWindow

Write-Host "Frontend started (PID: $($frontendProcess.Id))" -ForegroundColor Green
Write-Host "" -ForegroundColor White
Write-Host "========================================" -ForegroundColor Cyan
Write-Host "DenV Development Environment Running" -ForegroundColor Cyan
Write-Host "========================================" -ForegroundColor Cyan
Write-Host "Backend:  http://localhost:2809" -ForegroundColor Green
Write-Host "Frontend: http://localhost:5173" -ForegroundColor Green
Write-Host "" -ForegroundColor White
Write-Host "Press Ctrl+C to stop all services" -ForegroundColor Yellow

# Wait for both processes
try {
    $serverProcess.WaitForExit()
    $frontendProcess.WaitForExit()
} finally {
    # Cleanup processes on exit
    if ($serverProcess -and !$serverProcess.HasExited) {
        Stop-Process -Id $serverProcess.Id -Force
    }
    if ($frontendProcess -and !$frontendProcess.HasExited) {
        Stop-Process -Id $frontendProcess.Id -Force
    }
}
