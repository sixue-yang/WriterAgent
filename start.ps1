param(
    [int]$ApiPort = 8000,
    [int]$WebPort = 3000
)

$ErrorActionPreference = "Stop"
$RepoRoot = Split-Path -Parent $MyInvocation.MyCommand.Path
Set-Location $RepoRoot

Write-Host "==> Checking toolchain..." -ForegroundColor Cyan
if (-not (Get-Command uv -ErrorAction SilentlyContinue)) {
    throw "uv not found. Install from https://docs.astral.sh/uv/getting-started/installation/"
}
if (-not (Get-Command node -ErrorAction SilentlyContinue)) {
    throw "Node.js not found. Install Node.js >= 24 from https://nodejs.org/"
}
$nodeMajor = [int]((node -v).TrimStart('v').Split('.')[0])
if ($nodeMajor -lt 24) {
    throw "Node.js >= 24 is required for @deepseek-ai/dsh (detected: $(node -v))."
}

if (-not (Test-Path ".env")) {
    Copy-Item ".env.example" ".env"
    Write-Host "==> Created .env from .env.example (you can configure API Key in Web UI)." -ForegroundColor Yellow
}

if (-not (Test-Path ".venv")) {
    Write-Host "==> Installing Python dependencies (uv sync)..." -ForegroundColor Cyan
    uv sync
}

if (-not (Test-Path "apps\dsh\node_modules\@deepseek-ai\dsh")) {
    Write-Host "==> Installing DeepSeek Harness runtime (apps/dsh)..." -ForegroundColor Cyan
    Push-Location "apps\dsh"
    npm install
    Pop-Location
}

if (-not (Test-Path "apps\web\node_modules")) {
    Write-Host "==> Installing Next.js frontend dependencies (apps/web)..." -ForegroundColor Cyan
    Push-Location "apps\web"
    npm install
    Pop-Location
}

Write-Host "==> Starting FastAPI + /mcp backend on http://127.0.0.1:$ApiPort ..." -ForegroundColor Green
$apiProc = Start-Process -FilePath "uv" -ArgumentList @("run", "uvicorn", "apps.api.writer_agent_api.main:app", "--host", "127.0.0.1", "--port", "$ApiPort") -WorkingDirectory $RepoRoot -PassThru

Write-Host "==> Starting Next.js Web Studio on http://127.0.0.1:$WebPort ..." -ForegroundColor Green
$env:NEXT_PUBLIC_WRITER_AGENT_API = "http://127.0.0.1:$ApiPort"
$webCmd = "Set-Location '$RepoRoot\apps\web'; `$env:NEXT_PUBLIC_WRITER_AGENT_API='http://127.0.0.1:$ApiPort'; npm run dev -- --port $WebPort"
$webProc = Start-Process -FilePath "powershell" -ArgumentList @("-NoProfile", "-Command", $webCmd) -WorkingDirectory (Join-Path $RepoRoot "apps\web") -PassThru

Write-Host ""
Write-Host "WriterAgent is starting!" -ForegroundColor Cyan
Write-Host "  Studio UI : http://127.0.0.1:$WebPort"
Write-Host "  API / MCP : http://127.0.0.1:$ApiPort  (MCP: /mcp)"
Write-Host "Press Ctrl+C to stop both processes." -ForegroundColor DarkGray

try {
    Wait-Process -Id $apiProc.Id, $webProc.Id
} finally {
    if ($apiProc -and -not $apiProc.HasExited) { Stop-Process -Id $apiProc.Id -Force -ErrorAction SilentlyContinue }
    if ($webProc -and -not $webProc.HasExited) { Stop-Process -Id $webProc.Id -Force -ErrorAction SilentlyContinue }
}
