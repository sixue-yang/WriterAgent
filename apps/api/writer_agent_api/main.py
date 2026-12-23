from __future__ import annotations

from contextlib import asynccontextmanager

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
from mcp.server.transport_security import TransportSecuritySettings

from .deps import gate_service, knowledge_store, material_service, style_service, workspace_service
from .mcp.server import build_mcp_server
from .routers import chat, diagnose, health, llm_settings, materials, revise, styles, workspace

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
    async with mcp_server.session_manager.run():
        yield


app = FastAPI(title="WriterAgent API", version="0.4.0", lifespan=lifespan)

app.add_middleware(
    CORSMiddleware,
    allow_origin_regex=r"https?://(localhost|127\.0\.0\.1):\d+",
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

app.include_router(health.router)
app.include_router(llm_settings.router)
app.include_router(chat.router)
app.include_router(workspace.router)
app.include_router(materials.router)
app.include_router(styles.router)
app.include_router(diagnose.router)
app.include_router(revise.router)

# Mount MCP Streamable HTTP endpoint at /mcp (after API routers)
app.mount("/", _mcp_http_app)
