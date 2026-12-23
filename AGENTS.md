# AGENTS.md

This file gives Codex guidance for working in this repository.

## Project Overview

WriterAgent is a Chinese web-novel writing workbench. It combines a Next.js UI, a FastAPI backend, SQLite persistence, material-library import/search, diagnosis, fusion revision, and early Python Agent/RAG code kept for reuse.

## Commands

```powershell
# Install Python dependencies
uv sync

# Run the API
uv run uvicorn apps.api.writer_agent_api.main:app --host 127.0.0.1 --port 8000 --reload

# Run API smoke tests
uv run pytest apps/api/tests/test_phase1_api_smoke.py -q

# Run the web app
cd apps\web
npm install
$env:NEXT_PUBLIC_WRITER_AGENT_API = "http://127.0.0.1:8000"
npm run dev -- --port 3000

# Type-check the web app
npm run typecheck
```

## Architecture

```text
apps/
  api/                  FastAPI API layer and phase-one services
  web/                  Next.js app-router workbench UI
novel_agent/            Earlier Python Agent, RAG, domain and CLI modules
docs/                   Product and technical design documents
references/
  waqupin/              Reference VS Code extension source
  opendesign/           Visual design reference export
tests/                  Legacy Python tests
.runtime/               Local database/runtime files, ignored by Git
```

## Data Model Direction

- Material libraries are independent resources.
- Novel projects are isolated from one another.
- A project may reference selected material libraries.
- Story assets such as story core, characters, world view and outlines belong to one project.
- Chat context, diagnosis runs and revision records should be persisted and tied to project/chapter context.

## Documentation Encoding

- Do not embed Chinese document bodies directly in PowerShell strings.
- Use Node.js `fs.writeFileSync(..., "utf8")` or Python `Path.write_text(..., encoding="utf-8")` for Chinese documents.
- After writing Chinese docs, read them back as UTF-8 and scan for replacement characters, repeated question marks, and mojibake fragments.

## Working Rules

- Keep backend and frontend as core project code under `apps/api` and `apps/web`.
- Keep reference projects under `references/` and do not treat them as runtime source.
- Prefer minimal, focused changes that keep the current data-driven product direction intact.
- Do not commit or create branches unless the user explicitly asks.
