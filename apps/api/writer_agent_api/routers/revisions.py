"""REST API router for segment patching, structured Diff review, revision pagination, and apply/reject/rollback (v1.2 M2-2 / B-04)."""

from __future__ import annotations

import logging

from fastapi import APIRouter, Body, Query
from fastapi.responses import JSONResponse

from ..deps import diff_service, memory_sync_service, workflow_service, workspace_service
from ..schemas import (
    PatchChapterSegmentRequest,
    PatchChapterSegmentResponse,
    RevisionActionResponse,
    RevisionApplyRequest,
    RevisionDiffResponse,
    RevisionListPageResponse,
    RevisionRollbackRequest,
    RewritePlagiarismRequest,
    RewritePlagiarismResponse,
)

logger = logging.getLogger(__name__)
router = APIRouter(prefix="/api", tags=["revisions"])


def _not_found(detail: str = "资源不存在或无权访问。") -> JSONResponse:
    return JSONResponse(status_code=404, content={"detail": detail, "code": "RESOURCE_NOT_FOUND"})


@router.post(
    "/projects/{project_id}/chapters/{chapter_id}/patch-segment",
    response_model=PatchChapterSegmentResponse,
    response_model_by_alias=True,
)
def patch_chapter_segment(
    project_id: str,
    chapter_id: str,
    request: PatchChapterSegmentRequest,
) -> PatchChapterSegmentResponse:
    """单段或多段单快照局部精修（支持 paragraph_index / anchor_text + contextBefore/contextAfter，candidate/direct）。"""
    try:
        return diff_service().patch_chapter_segment(
            project_id,
            chapter_id,
            mode=request.mode,
            paragraph_index=request.paragraph_index,
            anchor_text=request.anchor_text,
            context_before=request.context_before,
            context_after=request.context_after,
            replacement_text=request.replacement_text,
            patches=request.patches,
            reason=request.reason,
            apply_mode=request.apply_mode,
            source_engine="manual",
            memory_sync=memory_sync_service(),
        )
    except KeyError:
        logger.warning(
            "security_guard_triggered guard=idor http_status=404 route=patch_segment project_id=%s",
            project_id,
        )
        return _not_found()  # type: ignore[return-value]


@router.get(
    "/projects/{project_id}/revisions",
    response_model=RevisionListPageResponse,
    response_model_by_alias=True,
)
def list_revisions_page(
    project_id: str,
    chapterId: str | None = Query(default=None),
    chapter_id: str | None = Query(default=None),
    status: str | None = Query(default=None),
    before: str | None = Query(default=None),
    limit: int = Query(default=30, ge=1, le=100),
) -> RevisionListPageResponse:
    """分页查询项目修订历史（支持按章节、状态、游标过滤，取消全书 20 条上限）。"""
    effective_chapter_id = chapterId if chapterId is not None else chapter_id
    try:
        items, has_more, before_cursor, total = workspace_service().list_revisions_page(
            project_id,
            chapter_id=effective_chapter_id,
            status=status,
            before=before,
            limit=limit,
        )
    except KeyError:
        return _not_found()  # type: ignore[return-value]
    return RevisionListPageResponse(
        items=items,
        hasMore=has_more,
        beforeCursor=before_cursor,
        total=total,
    )


@router.get(
    "/projects/{project_id}/revisions/{revision_id}/diff",
    response_model=RevisionDiffResponse,
    response_model_by_alias=True,
)
def get_revision_diff(project_id: str, revision_id: str) -> RevisionDiffResponse:
    """获取指定修订稿的段落级结构化红绿 Diff、冲突检测、溯源卡与每 Hunk 防洗稿分级。"""
    try:
        return diff_service().get_revision_diff(project_id, revision_id)
    except KeyError:
        logger.warning(
            "security_guard_triggered guard=idor http_status=404 route=revision_diff project_id=%s",
            project_id,
        )
        return _not_found()  # type: ignore[return-value]


@router.post(
    "/projects/{project_id}/revisions/{revision_id}/rewrite-plagiarism",
    response_model=RewritePlagiarismResponse,
    response_model_by_alias=True,
)
def rewrite_revision_plagiarism(
    project_id: str,
    revision_id: str,
    request: RewritePlagiarismRequest = Body(default_factory=RewritePlagiarismRequest),
) -> RewritePlagiarismResponse:
    """B-01 / G-06：针对 pending 修订稿的高危重合（或指定）Hunk 执行一键避重重写并复检。"""
    try:
        rev, diff = workflow_service().rewrite_plagiarism_hunks(
            project_id,
            revision_id,
            hunk_ids=request.hunk_ids,
            diff_service=diff_service(),
        )
        return RewritePlagiarismResponse(revision=rev, diff=diff)
    except KeyError:
        logger.warning(
            "security_guard_triggered guard=idor http_status=404 route=rewrite_plagiarism project_id=%s",
            project_id,
        )
        return _not_found()  # type: ignore[return-value]


@router.post(
    "/projects/{project_id}/revisions/{revision_id}/apply",
    response_model=RevisionActionResponse,
    response_model_by_alias=True,
)
def apply_revision(
    project_id: str,
    revision_id: str,
    request: RevisionApplyRequest = Body(default_factory=RevisionApplyRequest),
) -> RevisionActionResponse:
    """应用 pending 候选修订稿（支持按 hunk 逐段采纳、force 冲突覆盖与 forceOverwrite 放行字数骤降）。"""
    try:
        return diff_service().apply_revision(
            project_id,
            revision_id,
            accepted_hunk_ids=request.accepted_hunk_ids,
            force=request.force,
            force_overwrite=request.force_overwrite,
            memory_sync=memory_sync_service(),
        )
    except KeyError:
        logger.warning(
            "security_guard_triggered guard=idor http_status=404 route=revision_apply project_id=%s",
            project_id,
        )
        return _not_found()  # type: ignore[return-value]


@router.post(
    "/projects/{project_id}/revisions/{revision_id}/reject",
    response_model=RevisionActionResponse,
    response_model_by_alias=True,
)
def reject_revision(project_id: str, revision_id: str) -> RevisionActionResponse:
    """拒绝 pending 候选修订稿（正文保持不变）。"""
    try:
        return diff_service().reject_revision(project_id, revision_id)
    except KeyError:
        logger.warning(
            "security_guard_triggered guard=idor http_status=404 route=revision_reject project_id=%s",
            project_id,
        )
        return _not_found()  # type: ignore[return-value]


@router.post(
    "/projects/{project_id}/revisions/{revision_id}/rollback",
    response_model=RevisionActionResponse,
    response_model_by_alias=True,
)
def rollback_revision(
    project_id: str,
    revision_id: str,
    request: RevisionRollbackRequest = Body(default_factory=RevisionRollbackRequest),
) -> RevisionActionResponse:
    """一键回滚已应用修订稿至 beforeSnapshot（若应用后有人工二次编辑且未传 force 则返 409 REVISION_CONFLICT）。"""
    try:
        return diff_service().rollback_revision(
            project_id,
            revision_id,
            force=request.effective_force,
            memory_sync=memory_sync_service(),
        )
    except KeyError:
        logger.warning(
            "security_guard_triggered guard=idor http_status=404 route=revision_rollback project_id=%s",
            project_id,
        )
        return _not_found()  # type: ignore[return-value]
