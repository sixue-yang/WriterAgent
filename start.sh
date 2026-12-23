#!/usr/bin/env bash
set -euo pipefail

API_PORT="${API_PORT:-8000}"
WEB_PORT="${WEB_PORT:-3000}"
REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$REPO_ROOT"

echo "==> Checking toolchain..."
command -v uv >/dev/null 2>&1 || { echo "Error: uv not found. Install from https://docs.astral.sh/uv/"; exit 1; }
command -v node >/dev/null 2>&1 || { echo "Error: node not found. Install Node.js >= 24."; exit 1; }

NODE_MAJOR="$(node -v | sed 's/^v//' | cut -d. -f1)"
if [ "$NODE_MAJOR" -lt 24 ]; then
  echo "Error: Node.js >= 24 is required for @deepseek-ai/dsh (detected: $(node -v))."
  exit 1
fi

if [ ! -f ".env" ]; then
  cp ".env.example" ".env"
  echo "==> Created .env from .env.example (you can configure API Key in Web UI)."
fi

if [ ! -d ".venv" ]; then
  echo "==> Installing Python dependencies (uv sync)..."
  uv sync
fi

if [ ! -d "apps/dsh/node_modules/@deepseek-ai/dsh" ]; then
  echo "==> Installing DeepSeek Harness runtime (apps/dsh)..."
  (cd apps/dsh && npm install)
fi

if [ ! -d "apps/web/node_modules" ]; then
  echo "==> Installing Next.js frontend dependencies (apps/web)..."
  (cd apps/web && npm install)
fi

cleanup() {
  echo ""
  echo "==> Stopping WriterAgent..."
  kill "${API_PID:-}" "${WEB_PID:-}" 2>/dev/null || true
}
trap cleanup EXIT INT TERM

echo "==> Starting FastAPI + /mcp backend on http://127.0.0.1:${API_PORT} ..."
uv run uvicorn apps.api.writer_agent_api.main:app --host 127.0.0.1 --port "$API_PORT" &
API_PID=$!

echo "==> Starting Next.js Web Studio on http://127.0.0.1:${WEB_PORT} ..."
(cd apps/web && NEXT_PUBLIC_WRITER_AGENT_API="http://127.0.0.1:${API_PORT}" npm run dev -- --port "$WEB_PORT") &
WEB_PID=$!

echo ""
echo "WriterAgent is starting!"
echo "  Studio UI : http://127.0.0.1:${WEB_PORT}"
echo "  API / MCP : http://127.0.0.1:${API_PORT}  (MCP: /mcp)"
echo "Press Ctrl+C to stop both processes."

wait
