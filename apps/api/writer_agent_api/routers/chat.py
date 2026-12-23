"""Chat router powered by DeepSeek Harness + Novel Writing MCP Server."""

from __future__ import annotations

import json
import os
from collections.abc import AsyncIterator

from fastapi import APIRouter, Body, Request
from fastapi.responses import StreamingResponse

from ..deps import dsh_runner, workspace_service
from ..schemas import ChatMessageRequest

router = APIRouter(prefix="/api/chat", tags=["chat"])


def _sse(payload: dict) -> str:
    return f"data: {json.dumps(payload, ensure_ascii=False)}\n\n"


def _workspace_snapshot(project_id: str) -> dict:
    snap = workspace_service().get_workspace(project_id)
    return snap.model_dump(by_alias=True) if snap else {}


@router.get("/status")
async def chat_status():
    """Return DeepSeek Harness runtime status."""
    return dsh_runner().status()


@router.post("/reset")
async def chat_reset(payload: dict = Body(...)):
    """Clear the persisted DSH session id for a conversation so the next message starts fresh."""
    project_id = str(payload.get("projectId") or "demo-project")
    conversation_id = str(payload.get("conversationId") or "")
    if not conversation_id:
        conversation_id = workspace_service().get_context(project_id).conversation_id or ""
    dsh_runner().reset_session(project_id, conversation_id)
    return {"ok": True, "projectId": project_id, "conversationId": conversation_id}


@router.post("/messages/stream")
async def chat_messages_stream(request: ChatMessageRequest, http_request: Request):
    """Stream one conversational turn through DeepSeek Harness + /mcp."""
    ws = workspace_service()
    runner = dsh_runner()
    context = request.context or ws.get_context(request.project_id)
    conversation_id = request.conversation_id or context.conversation_id or ws._ensure_conversation(request.project_id)

    user_msg = ws.add_message(
        request.project_id,
        conversation_id,
        "user",
        request.content,
        {"context": context.model_dump(by_alias=True)},
    )

    mcp_url = os.environ.get("WRITER_MCP_URL") or f"{str(http_request.base_url).rstrip('/')}/mcp"

    async def event_stream() -> AsyncIterator[str]:
        yield _sse({
            "type": "user_message",
            "userMessage": user_msg.model_dump(by_alias=True),
            "conversationId": conversation_id,
        })

        chunks: list[str] = []
        tool_steps: list[dict] = []
        step_index: dict[str, int] = {}
        errored = False

        async for ev in runner.stream_turn(
            project_id=request.project_id,
            conversation_id=conversation_id,
            user_message=request.content,
            context=context,
            mcp_url=mcp_url,
        ):
            etype = ev.get("type")
            if etype == "delta":
                delta = str(ev.get("delta") or "")
                if delta:
                    chunks.append(delta)
                    yield _sse({"type": "delta", "delta": delta})
            elif etype == "tool_call":
                cid = str(ev.get("callId") or "")
                step = {
                    "callId": cid,
                    "tool": str(ev.get("tool") or ""),
                    "title": str(ev.get("title") or ""),
                    "status": "running",
                    "summary": "",
                    "kind": "",
                    "targetId": "",
                    "targetTitle": "",
                }
                step_index[cid] = len(tool_steps)
                tool_steps.append(step)
                yield _sse(ev)
            elif etype == "tool_result":
                cid = str(ev.get("callId") or "")
                ok = bool(ev.get("ok"))
                idx = step_index.get(cid)
                if idx is not None:
                    tool_steps[idx]["status"] = "done" if ok else "error"
                    tool_steps[idx]["summary"] = str(ev.get("summary") or "")
                    tool_steps[idx]["kind"] = str(ev.get("kind") or "")
                    tool_steps[idx]["targetId"] = str(ev.get("targetId") or "")
                    tool_steps[idx]["targetTitle"] = str(ev.get("targetTitle") or "")
                yield _sse(ev)
            elif etype == "workspace_update":
                yield _sse(ev)
            elif etype in ("status", "thinking"):
                yield _sse(ev)
            elif etype == "error":
                errored = True
                yield _sse({"type": "error", "error": str(ev.get("error") or "Agent 执行失败")})
                break

        if not errored:
            final_content = "".join(chunks).strip()
            assistant_payload: dict = {}
            if final_content or tool_steps:
                saved = ws.add_message(
                    request.project_id,
                    conversation_id,
                    "assistant",
                    final_content or "已完成操作。",
                    {
                        "source": "dsh",
                        "engine": "deepseek-harness",
                        "toolSteps": tool_steps,
                    },
                )
                assistant_payload = saved.model_dump(by_alias=True)
            yield _sse({
                "type": "done",
                "assistantMessage": assistant_payload,
                "workspace": _workspace_snapshot(request.project_id),
            })

    return StreamingResponse(
        event_stream(),
        media_type="text/event-stream",
        headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"},
    )
