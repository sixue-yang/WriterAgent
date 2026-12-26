from __future__ import annotations

import json
import logging
import sqlite3
import uuid
from typing import Any

from fastapi import APIRouter, Body, Depends, Query
from fastapi.responses import JSONResponse, StreamingResponse

from ..deps import (
    creation_service,
    delete_project_cascade,
    demo_seed_service,
    gate_service,
    knowledge_store,
    llm_client,
    memory_sync_service,
    stats_service,
    summarizer,
    verifier,
    workflow_service,
    workspace_service,
)
from ..llm import LlmError, require_llm_configured
from ..services.creation_service import ChapterLockedError, CreationService, run_coro_blocking
from ..services.workspace_service import _UNSET
from ..schemas import (
    ChapterCreateRequest,
    ChapterReorderRequest,
    ChapterResponse,
    ChapterStatusUpdateRequest,
    ChapterSummaryResponse,
    ChapterUpdateRequest,
    ContextPreview,
    DiagnoseWorkflowRequest,
    DiagnoseWorkflowResponse,
    ForeshadowEventResolveSyncRequest,
    ForeshadowingEventResponse,
    ForeshadowingTrackingResponse,
    FusionWorkflowRequest,
    FusionWorkflowResponse,
    GenerateChapterRequest,
    GenerateChapterResponse,
    GenerateOutlineRequest,
    GenerateOutlineResponse,
    IssueModel,
    KnowledgeQueryRequest,
    KnowledgeQueryResponse,
    LoreEntryCreateRequest,
    LoreEntryUpsertRequest,
    MemorySyncStatusResponse,
    PhaseStatusResponse,
    ProjectCreateRequest,
    ProjectResponse,
    ProjectUpdateRequest,
    StoryAssetCreateRequest,
    StoryAssetResponse,
    StoryAssetUpdateRequest,
    TimelineEventCreateRequest,
    TimelineEventUpsertRequest,
    VerifyResponse,
    WorkspaceContext,
    WorkspaceContextUpdateRequest,
    WorkspaceResponse,
    WritingParamsResponse,
)

logger = logging.getLogger(__name__)
router = APIRouter(prefix="/api", tags=["workspace"])


def _not_found(detail: str = "资源不存在或无权访问。") -> JSONResponse:
    return JSONResponse(status_code=404, content={"detail": detail, "code": "RESOURCE_NOT_FOUND"})


def _bad_request(detail: str, code: str = "VALIDATION_ERROR") -> JSONResponse:
    return JSONResponse(status_code=400, content={"detail": detail, "code": code})


def _hier_call(fn):
    try:
        return fn()
    except KeyError:
        return _not_found()
    except ValueError as exc:
        return _bad_request(str(exc))
    except sqlite3.IntegrityError as exc:
        logger.warning("SQLite integrity error in workspace router: %s", exc)
        return _bad_request("数据关联约束校验失败，请检查目标对象是否存在。")


@router.get("/workspace", response_model=WorkspaceResponse, response_model_by_alias=True)
def get_workspace(
    project_id: str = "demo-project",
    include_chapter_content: bool = Query(default=False),
    includeChapterContent: bool | None = Query(default=None),
) -> WorkspaceResponse:
    effective_include = (
        includeChapterContent if includeChapterContent is not None else include_chapter_content
    )
    try:
        return workspace_service().get_workspace(
            project_id,
            include_chapter_content=effective_include,
        )
    except KeyError:
        return _not_found()  # type: ignore[return-value]


@router.patch("/workspace/context", response_model=WorkspaceContext, response_model_by_alias=True)
def update_context(request: WorkspaceContextUpdateRequest, project_id: str = "demo-project") -> WorkspaceContext:
    try:
        return workspace_service().update_context(
            project_id,
            activePanel=request.active_panel,
            chapterId=request.chapter_id,
            conversationId=request.conversation_id,
            selectedText=request.selected_text,
            selectedParagraphIds=request.selected_paragraph_ids,
            activeMaterialLibraryIds=request.active_material_library_ids,
            activeAgentRunId=request.active_agent_run_id,
        )
    except KeyError:
        return _not_found()  # type: ignore[return-value]


@router.get("/projects", response_model=list[ProjectResponse], response_model_by_alias=True)
def list_projects() -> list[ProjectResponse]:
    return workspace_service().list_projects()


@router.post("/projects", response_model=WorkspaceResponse, response_model_by_alias=True)
def create_project(request: ProjectCreateRequest) -> WorkspaceResponse:
    return workspace_service().create_project(request.name, request.genre, request.state, request.story_core)


@router.post("/projects/seed-demo", response_model=WorkspaceResponse, response_model_by_alias=True)
def seed_demo_project() -> WorkspaceResponse:
    """M3-4：幂等创建独立可编辑体验示例书副本《雾港回声（体验版）》（零 LLM、record_stats=False 不虚增码字量）。"""
    return demo_seed_service().seed_demo_project()


@router.get(
    "/projects/{project_id}/writing-params",
    response_model=WritingParamsResponse,
    response_model_by_alias=True,
)
def get_writing_params(
    project_id: str,
    chapterId: str | None = Query(default=None),
    chapter_id: str | None = Query(default=None),
) -> WritingParamsResponse:
    """M3-2：读取全书默认与可选章节覆写合成后的网文创作参数（校验项目/章节 IDOR 归属）。"""
    eff_cid = (chapterId if chapterId is not None else chapter_id) or None
    try:
        res = workspace_service().get_writing_params(project_id, eff_cid)
    except KeyError:
        return _not_found()  # type: ignore[return-value]
    return WritingParamsResponse.model_validate(res)


@router.put(
    "/projects/{project_id}/writing-params",
    response_model=WritingParamsResponse,
    response_model_by_alias=True,
)
def update_book_writing_params(
    project_id: str,
    payload: dict[str, Any] = Body(...),
) -> WritingParamsResponse:
    """M3-2：更新书级默认网文创作参数（枚举非法返 400 WRITING_PARAMS_INVALID，越界返 422 VALIDATION_ERROR）。"""
    try:
        res = workspace_service().update_book_writing_params(project_id, payload)
    except KeyError:
        return _not_found()  # type: ignore[return-value]
    eff = res.get("effectiveParams") or {}
    try:
        stats_service().record_event(
            "writing_params_updated",
            project_id=project_id,
            numeric_value=float(eff.get("targetWordsPerChapter") or 3000),
            meta={
                "scope": "book",
                "pov_mode": str(eff.get("povMode") or "third_limited"),
                "platform_pacing": str(eff.get("platformPacing") or "custom"),
                "target_words": int(eff.get("targetWordsPerChapter") or 3000),
                "golden_three_guard": bool(eff.get("goldenThreeChaptersGuard", True)),
            },
        )
    except Exception:
        pass
    return WritingParamsResponse(
        bookParams=res["bookParams"],
        chapterOverride=None,
        effectiveParams=res["effectiveParams"],
    )


@router.put(
    "/projects/{project_id}/chapters/{chapter_id}/writing-params",
    response_model=WritingParamsResponse,
    response_model_by_alias=True,
)
def update_chapter_writing_params(
    project_id: str,
    chapter_id: str,
    payload: dict[str, Any] | None = Body(default=None),
) -> WritingParamsResponse:
    """M3-2 / G-04：更新单章网文参数覆写（支持 povCharacterName 与 chapterTag/chapterPacingRole/pacing_role，空体或 clearOverride=true 恢复继承全书）。"""
    clear_flag = (
        payload is None
        or len(payload) == 0
        or bool(payload.get("clearOverride") or payload.get("clear_override"))
    )
    try:
        res = workspace_service().update_chapter_writing_params(
            project_id,
            chapter_id,
            None if clear_flag else payload,
            clear_override=clear_flag,
        )
    except KeyError:
        return _not_found()  # type: ignore[return-value]
    eff = res.get("effectiveParams") or {}
    try:
        stats_service().record_event(
            "writing_params_updated",
            project_id=project_id,
            numeric_value=float(eff.get("targetWordsPerChapter") or 3000),
            meta={
                "scope": "chapter",
                "pov_mode": str(eff.get("povMode") or "third_limited"),
                "platform_pacing": str(eff.get("platformPacing") or "custom"),
                "target_words": int(eff.get("targetWordsPerChapter") or 3000),
                "golden_three_guard": bool(eff.get("goldenThreeChaptersGuard", True)),
            },
        )
    except Exception:
        pass
    return WritingParamsResponse.model_validate(res)


@router.patch("/projects/{project_id}", response_model=ProjectResponse, response_model_by_alias=True)
def update_project(project_id: str, request: ProjectUpdateRequest) -> ProjectResponse:
    try:
        return workspace_service().update_project(project_id, request.name, request.genre, request.state, request.story_core)
    except KeyError:
        return _not_found()  # type: ignore[return-value]


@router.post("/projects/{project_id}/chapters", response_model=ChapterResponse, response_model_by_alias=True)
def create_chapter(project_id: str, request: ChapterCreateRequest) -> ChapterResponse:
    try:
        chapter = workspace_service().create_chapter(
            project_id,
            request.title,
            request.chapter_order,
            request.content,
            request.status,
            volume_id=request.volume_id,
        )
    except KeyError:
        return _not_found()  # type: ignore[return-value]
    except ValueError as exc:
        return _bad_request(str(exc))  # type: ignore[return-value]
    if (chapter.content or "").strip():
        memory_sync_service().schedule(project_id, chapter.id, chapter.content)
    return chapter


@router.get(
    "/projects/{project_id}/chapters/{chapter_id}",
    response_model=ChapterResponse,
    response_model_by_alias=True,
)
def get_chapter_detail(project_id: str, chapter_id: str) -> ChapterResponse:
    """按章懒加载完整正文与元数据（校验跨项目 IDOR 归属）。"""
    try:
        return workspace_service().get_chapter(project_id, chapter_id)
    except KeyError:
        logger.warning(
            "security_guard_triggered guard=idor http_status=404 route=get_chapter project_id=%s",
            project_id,
        )
        return _not_found()  # type: ignore[return-value]


@router.post(
    "/projects/{project_id}/chapters/generate",
    response_model=GenerateChapterResponse,
    response_model_by_alias=True,
)
def generate_chapter(
    project_id: str,
    payload: GenerateChapterRequest,
    creation: CreationService = Depends(creation_service),
) -> GenerateChapterResponse:
    """续写下一章：装配上下文 → LLM 生成 → draft 落库。"""
    if payload.project_id != project_id:
        payload = payload.model_copy(update={"project_id": project_id})
    try:
        return creation.generate_chapter(payload)
    except KeyError:
        return _not_found()  # type: ignore[return-value]


@router.post("/projects/{project_id}/chapters/generate-stream")
def generate_chapter_stream(
    project_id: str,
    payload: GenerateChapterRequest,
    creation: CreationService = Depends(creation_service),
):
    """续写下一章（流式）：SSE 推送文本 delta，前端拼装全文后自行落库。"""
    if payload.project_id != project_id:
        payload = payload.model_copy(update={"project_id": project_id})
    if payload.target_chapter_id:
        try:
            target = workspace_service().get_chapter(project_id, payload.target_chapter_id)
        except KeyError:
            return _not_found()
        if target.status == "locked":
            raise ChapterLockedError()
    require_llm_configured(llm_client())
    goal = payload.user_goal or ""
    after_id = payload.after_chapter_id
    target_id = payload.target_chapter_id

    def event_gen():
        try:
            for delta in creation.generate_chapter_stream(
                project_id,
                after_id,
                goal,
                target_chapter_id=target_id,
            ):
                yield f"data: {json.dumps({'delta': delta}, ensure_ascii=False)}\n\n"
            yield f"data: {json.dumps({'done': True})}\n\n"
        except LlmError as e:
            yield f"data: {json.dumps({'error': e.detail, 'code': e.code}, ensure_ascii=False)}\n\n"
        except Exception as e:
            logger.warning("generate_chapter_stream failed project_id=%s", project_id, exc_info=True)
            yield f"data: {json.dumps({'error': str(e)}, ensure_ascii=False)}\n\n"

    return StreamingResponse(
        event_gen(),
        media_type="text/event-stream",
        headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"},
    )


@router.post(
    "/projects/{project_id}/generate-outline",
    response_model=GenerateOutlineResponse,
    response_model_by_alias=True,
)
def generate_outline(
    project_id: str,
    payload: GenerateOutlineRequest,
    creation: CreationService = Depends(creation_service),
) -> GenerateOutlineResponse:
    """生成 N 章大纲：装配设定 → LLM 规划 → 存为 outline 资产。"""
    if payload.project_id != project_id:
        payload = payload.model_copy(update={"project_id": project_id})
    try:
        workspace_service().ensure_project(project_id)
        return creation.generate_outline(payload)
    except KeyError:
        return _not_found()  # type: ignore[return-value]


@router.post("/projects/{project_id}/story-assets", response_model=StoryAssetResponse, response_model_by_alias=True)
def create_story_asset(project_id: str, request: StoryAssetCreateRequest) -> StoryAssetResponse:
    try:
        return workspace_service().create_story_asset(project_id, request.type, request.title, request.content, request.sort_order)
    except KeyError:
        return _not_found()  # type: ignore[return-value]
    except ValueError as exc:
        return _bad_request(str(exc))  # type: ignore[return-value]


@router.patch("/projects/{project_id}/story-assets/{asset_id}", response_model=StoryAssetResponse, response_model_by_alias=True)
def update_story_asset(project_id: str, asset_id: str, request: StoryAssetUpdateRequest) -> StoryAssetResponse:
    try:
        return workspace_service().update_story_asset(project_id, asset_id, request.type, request.title, request.content, request.sort_order)
    except KeyError:
        return _not_found()  # type: ignore[return-value]
    except ValueError as exc:
        return _bad_request(str(exc))  # type: ignore[return-value]


@router.delete("/projects/{project_id}/story-assets/{asset_id}")
def delete_story_asset(project_id: str, asset_id: str):
    try:
        workspace_service().delete_story_asset(project_id, asset_id)
        return {"status": "deleted"}
    except KeyError:
        return _not_found()


@router.patch("/projects/{project_id}/chapters/{chapter_id}", response_model=ChapterResponse, response_model_by_alias=True)
def update_chapter(project_id: str, chapter_id: str, request: ChapterUpdateRequest) -> ChapterResponse:
    ws = workspace_service()
    prev_content: str | None = None
    if request.content is not None:
        try:
            prev_content = ws.get_chapter(project_id, chapter_id).content
        except KeyError:
            return _not_found()  # type: ignore[return-value]
    volume_arg = request.volume_id if "volume_id" in request.model_fields_set else _UNSET
    try:
        updated = ws.update_chapter(
            project_id,
            chapter_id,
            request.content,
            request.status,
            request.title,
            request.chapter_order,
            volume_id=volume_arg,
        )
    except KeyError:
        return _not_found()  # type: ignore[return-value]
    except ValueError as exc:
        return _bad_request(str(exc))  # type: ignore[return-value]

    # 仅在本次请求携带了非空且发生变更的 content 时异步投递防抖记忆提取，不阻塞保存响应。
    if (
        request.content is not None
        and (updated.content or "").strip()
        and updated.content != prev_content
    ):
        memory_sync_service().schedule(project_id, chapter_id, updated.content)
    return updated


@router.get(
    "/projects/{project_id}/chapters/{chapter_id}/memory-sync-status",
    response_model=MemorySyncStatusResponse,
    response_model_by_alias=True,
)
def get_chapter_memory_sync_status(project_id: str, chapter_id: str) -> MemorySyncStatusResponse:
    """查询单章后台异步记忆提取状态（idle / pending / syncing / synced / failed / skipped_unconfigured）。"""
    try:
        workspace_service().get_chapter(project_id, chapter_id)
    except KeyError:
        return _not_found()  # type: ignore[return-value]
    record = memory_sync_service().get_status(project_id, chapter_id)
    return MemorySyncStatusResponse(
        projectId=record.project_id,
        chapterId=record.chapter_id,
        status=record.status,
        updatedAt=record.updated_at,
        error=record.error,
    )


@router.put(
    "/projects/{project_id}/chapters/reorder",
    response_model=list[ChapterResponse],
    response_model_by_alias=True,
)
def reorder_chapters(project_id: str, request: ChapterReorderRequest) -> list[ChapterResponse]:
    """按传入顺序批量更新章节 chapter_order（1..N），事务保证一致性。"""
    try:
        return workspace_service().reorder_chapters(project_id, request.chapter_ids)
    except KeyError:
        return _not_found()  # type: ignore[return-value]
    except ValueError as exc:
        return _bad_request(str(exc))  # type: ignore[return-value]


@router.patch(
    "/projects/{project_id}/chapters/{chapter_id}/status",
    response_model=ChapterResponse,
    response_model_by_alias=True,
)
def update_chapter_status(project_id: str, chapter_id: str, request: ChapterStatusUpdateRequest) -> ChapterResponse:
    """便捷端点：仅切换章节状态（draft/reviewing/revised/locked）。"""
    try:
        return workspace_service().set_chapter_status(project_id, chapter_id, request.status)
    except KeyError:
        return _not_found()  # type: ignore[return-value]
    except ValueError as exc:
        return _bad_request(str(exc))  # type: ignore[return-value]


@router.delete("/projects/{project_id}")
def delete_project(project_id: str):
    try:
        delete_project_cascade(project_id)
        return {"status": "deleted"}
    except KeyError:
        return _not_found()


@router.delete("/projects/{project_id}/chapters/{chapter_id}")
def delete_chapter(project_id: str, chapter_id: str):
    try:
        workspace_service().delete_chapter(project_id, chapter_id)
        memory_sync_service().cancel_chapter(project_id, chapter_id)
        return {"status": "deleted"}
    except KeyError:
        return _not_found()


# ─── 章节摘要 / 上下文预览（里程碑 3 长篇上下文工程） ──────────────


_LABEL_MAP = {
    "story_core": "故事核",
    "worldbuilding": "世界观规则",
    "recent_summaries": "近章摘要",
    "previous_tail": "前章结尾",
    "characters": "相关人物",
    "foreshadowing": "伏笔",
    "outline": "大纲",
    "assets": "资产",
    "previous_chapter": "前一章",
}


def _summary_to_response(data: dict) -> ChapterSummaryResponse:
    return ChapterSummaryResponse(
        chapterId=data.get("chapter_id", ""),
        projectId=data.get("project_id", ""),
        summary=data.get("summary", ""),
        keyEvents=data.get("key_events") or data.get("keyEvents") or [],
        charactersPresent=data.get("characters_present") or data.get("charactersPresent") or [],
        foreshadowingProgress=data.get("foreshadowing_progress") or data.get("foreshadowingProgress") or [],
        tokenCount=int(data.get("token_count") or 0),
        sourceTextLength=int(data.get("source_text_length") or 0),
        source=str(data.get("source") or "auto"),
        contentHash=str(data.get("content_hash") or data.get("contentHash") or ""),
    )


@router.post(
    "/projects/{project_id}/chapters/{chapter_id}/summarize",
    response_model=ChapterSummaryResponse,
    response_model_by_alias=True,
)
def summarize_chapter(project_id: str, chapter_id: str) -> ChapterSummaryResponse:
    """手动生成 / 刷新某章摘要（里程碑 3 L4 滚动记忆）。"""
    ws = workspace_service()
    try:
        chapter = ws.get_chapter(project_id, chapter_id)
    except KeyError:
        return _not_found()  # type: ignore[return-value]
    result = summarizer().summarize_and_save(
        chapter_id,
        project_id,
        chapter.title,
        chapter.content,
        source="manual",
    )
    saved = ws.get_chapter_summary(chapter_id, project_id=project_id) or {}
    merged = {**result, **saved}
    if "chapter_id" not in merged:
        merged["chapter_id"] = chapter_id
    if "project_id" not in merged:
        merged["project_id"] = project_id
    return _summary_to_response(merged)


@router.post("/projects/{project_id}/summarize-all")
def summarize_all(project_id: str) -> dict[str, int]:
    """批量给**无摘要**的章节生成摘要。返回 summarized/skipped 计数。"""
    require_llm_configured(llm_client())
    ws = workspace_service()
    try:
        ws.ensure_project(project_id)
        chapters = ws.list_chapters(project_id)
    except KeyError:
        return _not_found()  # type: ignore[return-value]
    existing = {s["chapter_id"] for s in ws.list_chapter_summaries(project_id)}
    summarizer_instance = summarizer()
    summarized = 0
    skipped = 0
    for ch in chapters:
        if ch.id in existing:
            skipped += 1
            continue
        if not (ch.content or "").strip():
            skipped += 1
            continue
        try:
            summarizer_instance.summarize_and_save(
                ch.id,
                project_id,
                ch.title,
                ch.content,
                source="manual",
            )
            summarized += 1
        except LlmError:
            raise
        except Exception:
            logger.warning(
                "summarize_all failed for project_id=%s chapter_id=%s",
                project_id,
                ch.id,
                exc_info=True,
            )
            skipped += 1
    return {"summarized": summarized, "skipped": skipped}


@router.get(
    "/projects/{project_id}/chapters/{chapter_id}/summary",
    response_model=ChapterSummaryResponse,
    response_model_by_alias=True,
)
def get_chapter_summary(project_id: str, chapter_id: str) -> ChapterSummaryResponse:
    """读取某章摘要。无摘要或跨项目返回 404。"""
    data = workspace_service().get_chapter_summary(chapter_id, project_id=project_id)
    if not data:
        return _not_found(f"无摘要：{chapter_id}")  # type: ignore[return-value]
    return _summary_to_response(data)


@router.post(
    "/projects/{project_id}/context-preview",
    response_model=ContextPreview,
    response_model_by_alias=True,
)
def context_preview(
    project_id: str,
    payload: dict[str, Any] = Body(default_factory=dict),
) -> ContextPreview:
    """预览创作链装配的上下文（供前端在生成前看到将注入哪些段、总 token）。

    body: ``{"afterChapterId": "...", "userGoal": "..."}``（均可选）。
    """
    after_chapter_id = payload.get("afterChapterId")
    user_goal = payload.get("userGoal") or ""
    try:
        workspace_service().ensure_project(project_id)
        service = creation_service()
        ctx = service._assemble_ctx(project_id, after_chapter_id, user_goal)
    except KeyError:
        return _not_found()  # type: ignore[return-value]
    return service._build_context_preview(ctx)


# ─── 聊天入口已迁移至 routers/chat.py（架构重构 2026-07-07）──────────
# 旧 /chat/messages、/chat/messages/stream、/chat/approve、/chat/resume
# 统一为 /api/chat/messages/stream + /api/chat/resume + /api/chat/state，
# 由 IntakeGraph / PhaseGraph 分流处理，pending_action 持久化驱动。



# ─── 里程碑 5-2：资产层级 REST（卷/角色/关系/章纲/角色状态/伏笔） ─────


def _hier_id(prefix: str) -> str:
    return f"{prefix}-{uuid.uuid4().hex[:10]}"


# ── 卷 ──
@router.get("/projects/{project_id}/volumes")
def list_volumes(project_id: str):
    return _hier_call(lambda: workspace_service().list_volumes(project_id))


@router.get("/projects/{project_id}/phase-status", response_model=PhaseStatusResponse, response_model_by_alias=True)
def get_phase_status(project_id: str) -> PhaseStatusResponse:
    try:
        return gate_service().to_phase_status(project_id)
    except KeyError:
        return _not_found()  # type: ignore[return-value]


@router.post("/projects/{project_id}/volumes")
def create_volume(project_id: str, payload: dict = Body(...)):
    return _hier_call(lambda: workspace_service().upsert_volume(project_id, _hier_id("vol"), payload))


@router.put("/projects/{project_id}/volumes/{volume_id}")
def update_volume(project_id: str, volume_id: str, payload: dict = Body(...)):
    return _hier_call(lambda: workspace_service().upsert_volume(project_id, volume_id, payload))


@router.delete("/projects/{project_id}/volumes/{volume_id}")
def remove_volume(project_id: str, volume_id: str):
    return _hier_call(lambda: (workspace_service().delete_volume(project_id, volume_id), {"status": "ok"})[1])


# ── 角色卡 ──
@router.get("/projects/{project_id}/characters")
def list_characters(project_id: str):
    return _hier_call(lambda: workspace_service().list_characters(project_id))


@router.post("/projects/{project_id}/characters")
def create_character(project_id: str, payload: dict = Body(...)):
    return _hier_call(lambda: workspace_service().upsert_character(project_id, _hier_id("char"), payload))


@router.put("/projects/{project_id}/characters/{character_id}")
def update_character(project_id: str, character_id: str, payload: dict = Body(...)):
    return _hier_call(lambda: workspace_service().upsert_character(project_id, character_id, payload))


@router.delete("/projects/{project_id}/characters/{character_id}")
def remove_character(project_id: str, character_id: str):
    return _hier_call(lambda: (workspace_service().delete_character(project_id, character_id), {"status": "ok"})[1])


# ── 角色关系（4 维张力） ──
@router.get("/projects/{project_id}/relationships")
def list_relationships(project_id: str):
    return _hier_call(lambda: workspace_service().list_relationships(project_id))


@router.post("/projects/{project_id}/relationships")
def create_relationship(project_id: str, payload: dict = Body(...)):
    return _hier_call(
        lambda: workspace_service().upsert_relationship(
            project_id, _hier_id("rel"), payload, validate_constraints=True
        )
    )


@router.put("/projects/{project_id}/relationships/{rel_id}")
def update_relationship(project_id: str, rel_id: str, payload: dict = Body(...)):
    return _hier_call(
        lambda: workspace_service().upsert_relationship(
            project_id, rel_id, payload, validate_constraints=True
        )
    )


@router.delete("/projects/{project_id}/relationships/{rel_id}")
def remove_relationship(project_id: str, rel_id: str):
    return _hier_call(lambda: (workspace_service().delete_relationship(project_id, rel_id), {"status": "ok"})[1])


# ── 章纲（与 chapter 1:1） ──
@router.get("/projects/{project_id}/chapters/{chapter_id}/outline")
def get_chapter_outline(project_id: str, chapter_id: str):
    outline = workspace_service().get_chapter_outline(chapter_id, project_id=project_id)
    if outline is None:
        return _not_found("章纲不存在")
    return outline


@router.put("/projects/{project_id}/chapters/{chapter_id}/outline")
def update_chapter_outline(project_id: str, chapter_id: str, payload: dict = Body(...)):
    return _hier_call(lambda: workspace_service().upsert_chapter_outline(project_id, chapter_id, payload))


# ── 每章角色状态 ──
@router.get("/projects/{project_id}/chapters/{chapter_id}/character-states")
def list_character_states(project_id: str, chapter_id: str):
    return _hier_call(lambda: workspace_service().list_character_states_for_chapter(chapter_id, project_id=project_id))


@router.post("/projects/{project_id}/chapters/{chapter_id}/character-states")
def upsert_character_state_route(project_id: str, chapter_id: str, payload: dict = Body(...)):
    body = dict(payload)
    body["chapter_id"] = chapter_id
    body.pop("chapterId", None)
    state_id = body.pop("id", None) or _hier_id("cstate")
    return _hier_call(lambda: workspace_service().upsert_character_state(project_id, state_id, body))


# ── 伏笔主表 ──
@router.get("/projects/{project_id}/foreshadows")
def list_foreshadows(project_id: str):
    return _hier_call(lambda: workspace_service().list_foreshadows(project_id))


@router.post("/projects/{project_id}/foreshadows")
def create_foreshadow(project_id: str, payload: dict = Body(...)):
    return _hier_call(lambda: workspace_service().upsert_foreshadow(project_id, _hier_id("fore"), payload))


@router.put("/projects/{project_id}/foreshadows/{foreshadow_id}")
def update_foreshadow(project_id: str, foreshadow_id: str, payload: dict = Body(...)):
    return _hier_call(lambda: workspace_service().upsert_foreshadow(project_id, foreshadow_id, payload))


@router.delete("/projects/{project_id}/foreshadows/{foreshadow_id}")
def remove_foreshadow(project_id: str, foreshadow_id: str):
    return _hier_call(lambda: (workspace_service().delete_foreshadow(project_id, foreshadow_id), {"status": "ok"})[1])


@router.post("/workflows/diagnose", response_model=DiagnoseWorkflowResponse, response_model_by_alias=True)
def run_diagnose_workflow(request: DiagnoseWorkflowRequest) -> DiagnoseWorkflowResponse:
    return workflow_service().run_diagnose(request)


@router.post("/workflows/fusion-revision", response_model=FusionWorkflowResponse, response_model_by_alias=True)
def run_fusion_revision(request: FusionWorkflowRequest) -> FusionWorkflowResponse:
    return workflow_service().run_fusion(request)


# ─── 一致性 / 知识查询 / 伏笔追踪（里程碑 4 知识系统） ──────────────


@router.post(
    "/projects/{project_id}/chapters/{chapter_id}/verify",
    response_model=VerifyResponse,
    response_model_by_alias=True,
)
def verify_chapter(project_id: str, chapter_id: str) -> VerifyResponse:
    """一致性检查：对比章节正文 vs 设定/角色/未回收伏笔，产出 Issue 列表。"""
    try:
        issues = verifier().verify_chapter(project_id, chapter_id)
    except KeyError:
        return _not_found()  # type: ignore[return-value]
    return VerifyResponse(
        issues=[
            IssueModel(severity=i.severity, message=i.message) for i in issues
        ]
    )


@router.post(
    "/projects/{project_id}/knowledge-query",
    response_model=KnowledgeQueryResponse,
    response_model_by_alias=True,
)
def knowledge_query(
    project_id: str, request: KnowledgeQueryRequest
) -> KnowledgeQueryResponse:
    """基于项目知识（设定/人物/伏笔/近章摘要）的自然语言查询。"""
    if not request.question.strip():
        return JSONResponse(  # type: ignore[return-value]
            status_code=422,
            content={"detail": "question 不能为空", "code": "VALIDATION_ERROR"},
        )
    try:
        answer = run_coro_blocking(
            knowledge_store().query(project_id, request.question)
        )
    except KeyError:
        return _not_found()  # type: ignore[return-value]
    return KnowledgeQueryResponse(answer=answer.text)


def _event_to_response(e: dict) -> ForeshadowingEventResponse:
    return ForeshadowingEventResponse(
        id=e.get("id", ""),
        chapterId=e.get("chapter_id", ""),
        chapterOrder=e.get("chapter_order"),
        action=e.get("action", ""),
        description=e.get("description", ""),
        foreshadowId=e.get("foreshadow_id"),
        syncStatus=e.get("sync_status") or "pending",
    )


@router.get(
    "/projects/{project_id}/foreshadowing",
    response_model=ForeshadowingTrackingResponse,
    response_model_by_alias=True,
)
def get_foreshadowing(project_id: str) -> ForeshadowingTrackingResponse:
    """伏笔追踪：返回全部事件 + 未回收列表。"""
    ws = workspace_service()
    try:
        ws.ensure_project(project_id)
    except KeyError:
        return _not_found()  # type: ignore[return-value]
    events = ws.list_foreshadowing_events(project_id)
    unresolved = ws.list_unresolved_foreshadowing(project_id)
    return ForeshadowingTrackingResponse(
        events=[_event_to_response(e) for e in events],
        unresolved=[_event_to_response(e) for e in unresolved],
    )


# ─── v1.2 动态记忆、时间线、词条百科与伏笔审批（M2-1 / RFC §3.2 B） ────


@router.get("/projects/{project_id}/character-states/effective")
def list_effective_character_states(
    project_id: str,
    chapterOrder: int | None = Query(default=None),
    chapter_order: int | None = Query(default=None),
    characterIds: str | None = Query(default=None),
    character_ids: str | None = Query(default=None),
):
    """返回截至第 N-1 章跨章实时回溯后的角色当前有效状态快照（隔离闪回章与死亡红标）。"""
    effective_order = chapterOrder if chapterOrder is not None else chapter_order
    raw_ids = characterIds if characterIds is not None else character_ids
    parsed_ids = [item.strip() for item in (raw_ids or "").split(",") if item.strip()] or None
    return _hier_call(
        lambda: workspace_service().get_effective_character_states_before(
            project_id,
            target_chapter_order=effective_order,
            character_ids=parsed_ids,
        )
    )


@router.get("/projects/{project_id}/timeline")
def list_timeline_events(
    project_id: str,
    chapterOrderMax: int | None = Query(default=None),
    chapter_order_max: int | None = Query(default=None),
):
    """查询故事时间线事件列表（支持按最大章序防剧透过滤）。"""
    effective_max = chapterOrderMax if chapterOrderMax is not None else chapter_order_max
    return _hier_call(
        lambda: workspace_service().list_timeline_events(project_id, chapter_order_max=effective_max)
    )


@router.post("/projects/{project_id}/timeline")
def create_timeline_event(project_id: str, request: TimelineEventCreateRequest):
    """新建故事时间线事件。"""
    payload = request.model_dump(exclude_unset=True)
    return _hier_call(
        lambda: workspace_service().upsert_timeline_event(project_id, _hier_id("tl"), payload)
    )


@router.put("/projects/{project_id}/timeline/{event_id}")
def update_timeline_event(project_id: str, event_id: str, request: TimelineEventUpsertRequest):
    """更新故事时间线事件（校验跨项目 IDOR）。"""
    payload = request.model_dump(exclude_unset=True)
    return _hier_call(
        lambda: workspace_service().upsert_timeline_event(project_id, event_id, payload)
    )


@router.delete("/projects/{project_id}/timeline/{event_id}")
def remove_timeline_event(project_id: str, event_id: str):
    """删除故事时间线事件（校验跨项目 IDOR）。"""
    return _hier_call(
        lambda: (workspace_service().delete_timeline_event(project_id, event_id), {"status": "ok"})[1]
    )


@router.get("/projects/{project_id}/lore")
def list_lore_entries(
    project_id: str,
    category: str = Query(default=""),
    q: str = Query(default=""),
    coreOnly: bool | None = Query(default=None),
    core_only: bool = Query(default=False),
    limit: int = Query(default=50, ge=1, le=200),
):
    """查询或检索结构化世界词条百科（q 非空时走双路直击 + FTS5 trigram 排序）。"""
    effective_core_only = coreOnly if coreOnly is not None else core_only
    return _hier_call(
        lambda: workspace_service().list_lore_entries(
            project_id,
            category=category,
            query=q,
            core_only=effective_core_only,
            limit=limit,
        )
    )


@router.post("/projects/{project_id}/lore")
def create_lore_entry(project_id: str, request: LoreEntryCreateRequest):
    """新建世界词条（强校验 6 项分类白名单，非法返 400 LORE_INVALID_CATEGORY，同步更新 FTS5）。"""
    payload = request.model_dump(exclude_unset=True)
    return _hier_call(
        lambda: workspace_service().upsert_lore_entry(project_id, _hier_id("lore"), payload)
    )


@router.put("/projects/{project_id}/lore/{entry_id}")
def update_lore_entry(project_id: str, entry_id: str, request: LoreEntryUpsertRequest):
    """更新世界词条（校验跨项目 IDOR 与分类白名单，同步更新 FTS5）。"""
    payload = request.model_dump(exclude_unset=True)
    return _hier_call(
        lambda: workspace_service().upsert_lore_entry(project_id, entry_id, payload)
    )


@router.delete("/projects/{project_id}/lore/{entry_id}")
def remove_lore_entry(project_id: str, entry_id: str):
    """删除世界词条并同步清理 FTS5 索引（校验跨项目 IDOR）。"""
    return _hier_call(
        lambda: (workspace_service().delete_lore_entry(project_id, entry_id), {"status": "ok"})[1]
    )


@router.post("/projects/{project_id}/foreshadowing-events/{event_id}/resolve-sync")
def resolve_foreshadow_event_sync(
    project_id: str,
    event_id: str,
    request: ForeshadowEventResolveSyncRequest,
):
    """人工审批 pending 伏笔事件（confirm_resolve / mark_advancing / link / promote / ignore）。"""
    def _run():
        res = workspace_service().resolve_foreshadow_event_sync(
            project_id,
            event_id,
            request.action,
            foreshadow_id=request.foreshadow_id,
            title=request.title,
            layer=request.layer,
        )
        raw_ev = res.get("event")
        if isinstance(raw_ev, dict):
            ev_camel = _event_to_response(raw_ev).model_dump(by_alias=True)
            ev_camel["projectId"] = raw_ev.get("project_id") or project_id
            if raw_ev.get("created_at"):
                ev_camel["createdAt"] = raw_ev["created_at"]
            return {"event": ev_camel, "foreshadow": res.get("foreshadow")}
        return res

    return _hier_call(_run)
