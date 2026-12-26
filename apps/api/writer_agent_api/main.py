from __future__ import annotations

import asyncio
from contextlib import asynccontextmanager

from fastapi import FastAPI, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse
from mcp.server.transport_security import TransportSecuritySettings

from .deps import (
    gate_service,
    knowledge_store,
    material_service,
    memory_sync_service,
    style_service,
    workspace_service,
)
from .llm import LlmError
from .mcp.server import build_mcp_server
from .routers import chat, diagnose, export, health, llm_settings, materials, revise, styles, workspace
from .services.creation_service import ChapterLockedError
from .services.dsh_runner import DshSecurityError, DshTurnConflictError
from .services.export_service import ExportError

mcp_server = build_mcp_server(
    workspace_service,
    material_service,
    knowledge_store,
    gate_service,
    style_service,
)

_mcp_http_app = mcp_server.streamable_http_app(
    streamable_http_path="/mcp",
    json_response=True,
    stateless_http=True,
    transport_security=TransportSecuritySettings(
        enable_dns_rebinding_protection=True,
        allowed_hosts=["127.0.0.1:*", "localhost:*", "testserver", "testserver:*"],
        allowed_origins=["http://127.0.0.1:*", "http://localhost:*"],
    ),
)


@asynccontextmanager
async def lifespan(_app: FastAPI):
    sync_svc = memory_sync_service()
    sync_svc.attach_loop(asyncio.get_running_loop())
    try:
        async with mcp_server.session_manager.run():
            yield
    finally:
        await sync_svc.shutdown()


app = FastAPI(title="WriterAgent API", version="1.1.0", lifespan=lifespan)

app.add_middleware(
    CORSMiddleware,
    allow_origin_regex=r"https?://(localhost|127\.0\.0\.1):\d+",
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
    expose_headers=[
        "Content-Disposition",
        "X-Export-Chapter-Count",
        "X-Export-Total-Chars",
    ],
)


@app.exception_handler(LlmError)
async def _handle_llm_error(_request: Request, exc: LlmError) -> JSONResponse:
    return JSONResponse(
        status_code=exc.status_code,
        content={"detail": exc.detail, "code": exc.code},
    )


@app.exception_handler(ChapterLockedError)
async def _handle_chapter_locked_error(_request: Request, exc: ChapterLockedError) -> JSONResponse:
    return JSONResponse(
        status_code=exc.status_code,
        content={"detail": exc.detail, "code": exc.code},
    )


@app.exception_handler(DshTurnConflictError)
async def _handle_dsh_turn_conflict(_request: Request, exc: DshTurnConflictError) -> JSONResponse:
    return JSONResponse(
        status_code=exc.status_code,
        content={"detail": exc.detail, "code": exc.code},
    )


@app.exception_handler(DshSecurityError)
async def _handle_dsh_security_error(_request: Request, exc: DshSecurityError) -> JSONResponse:
    return JSONResponse(
        status_code=exc.status_code,
        content={"detail": exc.detail, "code": exc.code},
    )


@app.exception_handler(ExportError)
async def _handle_export_error(_request: Request, exc: ExportError) -> JSONResponse:
    return JSONResponse(
        status_code=exc.status_code,
        content={"detail": exc.detail, "code": exc.code},
    )


app.include_router(health.router)
app.include_router(llm_settings.router)
app.include_router(chat.router)
app.include_router(workspace.router)
app.include_router(export.router)
app.include_router(materials.router)
app.include_router(styles.router)
app.include_router(diagnose.router)
app.include_router(revise.router)

# Mount MCP Streamable HTTP endpoint at /mcp (after API routers)
app.mount("/", _mcp_http_app)
