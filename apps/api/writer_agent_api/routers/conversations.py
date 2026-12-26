"""REST API router for multi-conversation CRUD management (v1.2 M2-4 / AC-24)."""

from __future__ import annotations

import logging

from fastapi import APIRouter, Body
from fastapi.responses import JSONResponse

from ..deps import dsh_runner, workspace_service
from ..schemas import (
    ConversationCreateRequest,
    ConversationDeleteResponse,
    ConversationRenameRequest,
    ConversationSummaryResponse,
)

logger = logging.getLogger(__name__)
router = APIRouter(prefix="/api", tags=["conversations"])


def _not_found(detail: str = "资源不存在或无权访问。") -> JSONResponse:
    return JSONResponse(status_code=404, content={"detail": detail, "code": "RESOURCE_NOT_FOUND"})


@router.get(
    "/projects/{project_id}/conversations",
    response_model=list[ConversationSummaryResponse],
    response_model_by_alias=True,
)
def list_conversations(project_id: str) -> list[ConversationSummaryResponse]:
    """按最近活跃时间倒序返回项目全部会话摘要列表。"""
    try:
        return workspace_service().list_conversations(project_id)
    except KeyError:
        return _not_found()  # type: ignore[return-value]


@router.post(
    "/projects/{project_id}/conversations",
    response_model=ConversationSummaryResponse,
    response_model_by_alias=True,
)
def create_conversation(
    project_id: str,
    request: ConversationCreateRequest = Body(default_factory=ConversationCreateRequest),
) -> ConversationSummaryResponse:
    """真实新建独立会话并切换当前项目上下文 conversationId。"""
    try:
        conv = workspace_service().create_conversation(
            project_id,
            title=request.title,
            switch_context=True,
        )
    except KeyError:
        return _not_found()  # type: ignore[return-value]
    except ValueError as exc:
        return JSONResponse(status_code=400, content={"detail": str(exc), "code": "VALIDATION_ERROR"})  # type: ignore[return-value]
    logger.info("conversation_action action=created message_count=0")
    return conv


@router.patch(
    "/projects/{project_id}/conversations/{conversation_id}",
    response_model=ConversationSummaryResponse,
    response_model_by_alias=True,
)
def rename_conversation(
    project_id: str,
    conversation_id: str,
    request: ConversationRenameRequest,
) -> ConversationSummaryResponse:
    """重命名会话标题（1~60 字，校验跨项目 IDOR 归属）。"""
    try:
        conv = workspace_service().rename_conversation(project_id, conversation_id, request.title)
    except KeyError:
        logger.warning(
            "security_guard_triggered guard=idor http_status=404 route=rename_conversation project_id=%s",
            project_id,
        )
        return _not_found()  # type: ignore[return-value]
    except ValueError as exc:
        return JSONResponse(status_code=400, content={"detail": str(exc), "code": "VALIDATION_ERROR"})  # type: ignore[return-value]
    logger.info("conversation_action action=renamed message_count=%d", conv.message_count)
    return conv


@router.delete(
    "/projects/{project_id}/conversations/{conversation_id}",
    response_model=ConversationDeleteResponse,
    response_model_by_alias=True,
)
def delete_conversation(
    project_id: str,
    conversation_id: str,
) -> ConversationDeleteResponse:
    """删除会话、消息及 DSH 运行态；流式生成中返 409 CHAT_TURN_IN_PROGRESS；删当前会话自动回退或建空会话。"""
    ws = workspace_service()
    try:
        conv = ws.get_conversation(project_id, conversation_id)
    except KeyError:
        logger.warning(
            "security_guard_triggered guard=idor http_status=404 route=delete_conversation project_id=%s",
            project_id,
        )
        return _not_found()  # type: ignore[return-value]

    if dsh_runner().is_turn_in_progress(project_id, conversation_id):
        return JSONResponse(  # type: ignore[return-value]
            status_code=409,
            content={
                "detail": "当前会话正在生成中，请先停止生成后再删除。",
                "code": "CHAT_TURN_IN_PROGRESS",
            },
        )

    try:
        active_id = ws.delete_conversation(project_id, conversation_id)
    except KeyError:
        return _not_found()  # type: ignore[return-value]

    logger.info("conversation_action action=deleted message_count=%d", conv.message_count)
    return ConversationDeleteResponse(status="deleted", activeConversationId=active_id)
