"""Chat router powered by DeepSeek Harness + Novel Writing MCP Server."""

from __future__ import annotations

import json
import logging
from collections.abc import AsyncIterator

from fastapi import APIRouter, Body, Query, Request
from fastapi.responses import JSONResponse, StreamingResponse

from ..deps import dsh_runner, workspace_service
from ..schemas import ChatMessageRequest, ChatMessagesPageResponse
from ..services.dsh_runner import (
    DshSecurityError,
    DshTurnConflictError,
    resolve_internal_mcp_url,
)

logger = logging.getLogger(__name__)
router = APIRouter(prefix="/api/chat", tags=["chat"])


def _sse(payload: dict) -> str:
    return f"data: {json.dumps(payload, ensure_ascii=False)}\n\n"


def _workspace_snapshot(project_id: str) -> dict:
    snap = workspace_service().get_workspace(project_id, include_chapter_content=False)
    return snap.model_dump(by_alias=True) if snap else {}


@router.get("/status")
async def chat_status():
    """Return DeepSeek Harness runtime status."""
    return dsh_runner().status()


@router.get(
    "/messages",
    response_model=ChatMessagesPageResponse,
    response_model_by_alias=True,
)
async def list_chat_messages(
    projectId: str | None = Query(default=None),
    project_id: str | None = Query(default=None),
    conversationId: str | None = Query(default=None),
    conversation_id: str | None = Query(default=None),
    before: str | None = Query(default=None),
    limit: int = Query(default=50, ge=1, le=200),
):
    """Cursor-paginated conversation message history (newest N by default, returned oldest -> newest)."""
    effective_project_id = projectId or project_id
    if not effective_project_id:
        return JSONResponse(
            status_code=422,
            content={"detail": "缺少 projectId 参数。", "code": "VALIDATION_ERROR"},
        )
    effective_conv_id = conversationId if conversationId is not None else conversation_id
    ws = workspace_service()
    try:
        ws.ensure_project(effective_project_id)
        conv_id = effective_conv_id or ws.get_context(effective_project_id).conversation_id or ws._ensure_conversation(effective_project_id)
    except KeyError:
        return JSONResponse(
            status_code=404,
            content={"detail": "资源不存在或无权访问。", "code": "RESOURCE_NOT_FOUND"},
        )
    messages, has_more, before_cursor = ws.list_messages_page(
        effective_project_id,
        conv_id,
        before=before,
        limit=limit,
    )
    return ChatMessagesPageResponse(
        conversationId=conv_id,
        messages=messages,
        hasMore=has_more,
        beforeCursor=before_cursor,
    )


@router.post("/reset")
async def chat_reset(payload: dict = Body(...)):
    """Clear the persisted DSH session id for a conversation so the next message starts fresh."""
    project_id = str(payload.get("projectId") or payload.get("project_id") or "demo-project")
    conversation_id = str(payload.get("conversationId") or payload.get("conversation_id") or "")
    if not conversation_id:
        try:
            conversation_id = workspace_service().get_context(project_id).conversation_id or ""
        except KeyError:
            return JSONResponse(
                status_code=404,
                content={"detail": "资源不存在或无权访问。", "code": "RESOURCE_NOT_FOUND"},
            )
    dsh_runner().reset_session(project_id, conversation_id)
    return {"ok": True, "projectId": project_id, "conversationId": conversation_id}


@router.post("/messages/stream")
async def chat_messages_stream(request: ChatMessageRequest, http_request: Request):
    """Stream one conversational turn through DeepSeek Harness + /mcp."""
    ws = workspace_service()
    runner = dsh_runner()

    try:
        mcp_url = resolve_internal_mcp_url(http_request)
    except DshSecurityError as exc:
        return JSONResponse(
            status_code=exc.status_code,
            content={"detail": exc.detail, "code": exc.code},
        )

    try:
        ws.ensure_project(request.project_id)
        context = request.context or ws.get_context(request.project_id)
        conversation_id = request.conversation_id or context.conversation_id or ws._ensure_conversation(request.project_id)
    except KeyError:
        return JSONResponse(
            status_code=404,
            content={"detail": "资源不存在或无权访问。", "code": "RESOURCE_NOT_FOUND"},
        )

    try:
        await runner.acquire_turn_lock(request.project_id, conversation_id)
    except DshTurnConflictError as exc:
        return JSONResponse(
            status_code=409,
            content={"detail": exc.detail, "code": "CHAT_TURN_IN_PROGRESS"},
        )

    try:
        user_msg = ws.add_message(
            request.project_id,
            conversation_id,
            "user",
            request.content,
            {"context": context.model_dump(by_alias=True)},
        )
    except KeyError:
        runner.release_turn_lock(request.project_id, conversation_id)
        return JSONResponse(
            status_code=404,
            content={"detail": "资源不存在或无权访问。", "code": "RESOURCE_NOT_FOUND"},
        )
    except Exception:
        runner.release_turn_lock(request.project_id, conversation_id)
        raise

    async def event_stream() -> AsyncIterator[str]:
        try:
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
                lock_already_held=True,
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
                    err_payload: dict = {
                        "type": "error",
                        "error": str(ev.get("error") or "Agent 执行失败"),
                    }
                    if ev.get("code"):
                        err_payload["code"] = str(ev["code"])
                    yield _sse(err_payload)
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
        except Exception:
            logger.error(
                "Unhandled error during chat SSE stream project_id=%s conversation_id=%s",
                request.project_id,
                conversation_id,
                exc_info=True,
            )
            yield _sse({
                "type": "error",
                "code": "INTERNAL_ERROR",
                "error": "本地服务处理异常，请稍后重试（已记录本地错误日志）。",
            })
        finally:
            runner.release_turn_lock(request.project_id, conversation_id)

    return StreamingResponse(
        event_stream(),
        media_type="text/event-stream",
        headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"},
    )
