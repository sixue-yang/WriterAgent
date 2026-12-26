"""REST API router for Chief-Editor 4D chapter review & drift-safe annotation polishing (v1.3 M3-3 / B-05 / G-04)."""

from __future__ import annotations

import logging

from fastapi import APIRouter, Body
from fastapi.responses import JSONResponse

from ..deps import editor_review_service
from ..schemas import (
    EditorReviewGetResponse,
    EditorReviewRunRequest,
    EditorReviewRunResponse,
    PolishAnnotationRequest,
    PolishAnnotationResponse,
)

logger = logging.getLogger(__name__)
router = APIRouter(prefix="/api", tags=["editor-review"])


def _not_found(detail: str = "资源不存在或无权访问。") -> JSONResponse:
    return JSONResponse(status_code=404, content={"detail": detail, "code": "RESOURCE_NOT_FOUND"})


@router.get(
    "/projects/{project_id}/chapters/{chapter_id}/editor-review",
    response_model=EditorReviewGetResponse,
    response_model_by_alias=True,
)
def get_chapter_editor_review(project_id: str, chapter_id: str) -> EditorReviewGetResponse:
    """查询最新主编四维审稿单、上轮总分、正文漂移标记与 0-Token 基础快览指标。"""
    try:
        return editor_review_service().get_latest_review(project_id, chapter_id)
    except KeyError:
        logger.warning(
            "security_guard_triggered guard=idor http_status=404 route=get_editor_review project_id=%s",
            project_id,
        )
        return _not_found()  # type: ignore[return-value]


@router.post(
    "/projects/{project_id}/chapters/{chapter_id}/editor-review",
    response_model=EditorReviewRunResponse,
    response_model_by_alias=True,
)
def run_chapter_editor_review(
    project_id: str,
    chapter_id: str,
    request: EditorReviewRunRequest | None = Body(default=None),
) -> EditorReviewRunResponse:
    """触发主编四维审稿（支持空请求体与 chapterTag/chapterPacingRole/pacing_role/pacingRole 兼容；三段字数门槛）。"""
    chapter_tag = request.resolved_chapter_tag if request is not None else None
    try:
        return editor_review_service().run_review(
            project_id,
            chapter_id,
            chapter_tag=chapter_tag,
        )
    except KeyError:
        logger.warning(
            "security_guard_triggered guard=idor http_status=404 route=run_editor_review project_id=%s",
            project_id,
        )
        return _not_found()  # type: ignore[return-value]


@router.post(
    "/projects/{project_id}/chapters/{chapter_id}/editor-review/polish-annotation",
    response_model=PolishAnnotationResponse,
    response_model_by_alias=True,
)
def polish_editor_review_annotation(
    project_id: str,
    chapter_id: str,
    request: PolishAnnotationRequest,
) -> PolishAnnotationResponse:
    """按主编单条批注直通 M3-1 双引擎产出待审红绿 Diff（含定稿锁 409、批注归属 404 与漂移 409 校验）。"""
    try:
        return editor_review_service().polish_annotation(
            project_id,
            chapter_id,
            request.review_id,
            request.annotation_id,
            polish_intensity=request.polish_intensity,
        )
    except KeyError:
        logger.warning(
            "security_guard_triggered guard=idor http_status=404 route=polish_annotation project_id=%s",
            project_id,
        )
        return _not_found()  # type: ignore[return-value]
