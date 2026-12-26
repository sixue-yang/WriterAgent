from __future__ import annotations

from typing import Any, Literal

from pydantic import BaseModel, Field, field_validator


class DomainError(Exception):
    """Structured business exception carrying HTTP status, RFC error code, and detail."""

    status_code: int = 400
    code: str = "VALIDATION_ERROR"

    def __init__(
        self,
        detail: str,
        *,
        code: str | None = None,
        status_code: int | None = None,
        extra: dict[str, Any] | None = None,
    ) -> None:
        super().__init__(detail)
        self.detail = detail
        if code is not None:
            self.code = code
        if status_code is not None:
            self.status_code = status_code
        self.extra: dict[str, Any] = dict(extra or {})

    def to_payload(self) -> dict[str, Any]:
        payload: dict[str, Any] = {"detail": self.detail, "code": self.code}
        if self.extra:
            payload.update(self.extra)
        return payload


class WorkspaceContext(BaseModel):
    project_id: str = Field(alias="projectId")
    chapter_id: str | None = Field(default=None, alias="chapterId")
    active_panel: str = Field(default="editor", alias="activePanel")
    conversation_id: str | None = Field(default=None, alias="conversationId")
    selected_text: str | None = Field(default=None, alias="selectedText")
    selected_paragraph_ids: list[str] = Field(default_factory=list, alias="selectedParagraphIds")
    active_material_library_ids: list[str] = Field(default_factory=list, alias="activeMaterialLibraryIds")
    active_agent_run_id: str | None = Field(default=None, alias="activeAgentRunId")

    model_config = {"populate_by_name": True}


class MaterialImportPathRequest(BaseModel):
    file_path: str = Field(alias="filePath")
    project_id: str = Field(default="demo-project", alias="projectId")

    model_config = {"populate_by_name": True}


class MaterialImportTextRequest(BaseModel):
    project_id: str = Field(default="demo-project", alias="projectId")
    file_name: str = Field(alias="fileName")
    text_content: str = Field(alias="textContent")
    library_name: str | None = Field(default=None, alias="libraryName")

    model_config = {"populate_by_name": True}


class MaterialSampleResponse(BaseModel):
    """素材库内单条素材样本（用于前端浏览区）。"""

    id: str
    library_id: str = Field(alias="libraryId")
    type: str
    text: str
    category: str
    subcategory: str = ""
    usage: str = ""
    examples: list[str] = Field(default_factory=list)
    score: float = 0
    copy_risk: str = Field(default="unknown", alias="copyRisk")
    source_type: str = Field(default="import", alias="sourceType")
    pain_points: list[str] = Field(default_factory=list, alias="painPoints")
    is_starred: bool = Field(default=False, alias="isStarred")

    model_config = {"populate_by_name": True}


class MaterialLibraryResponse(BaseModel):
    id: str
    name: str
    description: str = ""
    item_count: int = Field(alias="itemCount")
    type_counts: dict[str, int] = Field(default_factory=dict, alias="typeCounts")
    category_counts: dict[str, int] = Field(default_factory=dict, alias="categoryCounts")
    source_mode: str = Field(default="import", alias="sourceMode")
    source_work: str = Field(default="", alias="sourceWork")

    model_config = {"populate_by_name": True}


class MaterialSearchRequest(BaseModel):
    library_ids: list[str] = Field(default_factory=list, alias="libraryIds")
    problems: list[str] = Field(default_factory=list)
    need_categories: list[str] = Field(default_factory=list, alias="needCategories")
    need_types: list[str] = Field(default_factory=lambda: ["word", "sentence", "paragraph-template"], alias="needTypes")
    query: str = ""
    limit: int = 20

    model_config = {"populate_by_name": True}


class MaterialHit(BaseModel):
    id: str
    library_id: str = Field(alias="libraryId")
    type: str
    text: str
    category: str
    subcategory: str = ""
    usage: str = ""
    examples: list[str] = Field(default_factory=list)
    score: float = 0
    copy_risk: Literal["low", "medium", "high", "unknown"] = Field(default="unknown", alias="copyRisk")
    source_type: str = Field(default="import", alias="sourceType")
    pain_points: list[str] = Field(default_factory=list, alias="painPoints")
    is_starred: bool = Field(default=False, alias="isStarred")

    model_config = {"populate_by_name": True}


class MaterialSearchResponse(BaseModel):
    hits: list[MaterialHit]
    fusion_hints: list[str] = Field(default_factory=list, alias="fusionHints")
    word_bank: dict[str, list[str]] = Field(default_factory=dict, alias="wordBank")
    sentence_patterns: list[str] = Field(default_factory=list, alias="sentencePatterns")

    model_config = {"populate_by_name": True}


class DiagnoseRequest(BaseModel):
    project_id: str = Field(default="demo-project", alias="projectId")
    chapter_id: str | None = Field(default=None, alias="chapterId")
    source_text: str = Field(alias="sourceText")
    paragraph_ids: list[str] = Field(default_factory=list, alias="paragraphIds")
    user_goal: str = Field(default="降低 AI 味", alias="userGoal")
    context: WorkspaceContext | None = None

    model_config = {"populate_by_name": True}


class ParagraphDiagnosis(BaseModel):
    paragraph_id: str = Field(alias="paragraphId")
    scene: str
    function: str
    emotion: str
    pacing: str
    problems: list[str]
    need_categories: list[str] = Field(alias="needCategories")
    need_types: list[str] = Field(alias="needTypes")
    material_query: str = Field(alias="materialQuery")
    rewrite_goal: str = Field(alias="rewriteGoal")

    model_config = {"populate_by_name": True}


class DiagnoseResponse(BaseModel):
    diagnosis_id: str = Field(alias="diagnosisId")
    paragraphs: list[ParagraphDiagnosis]

    model_config = {"populate_by_name": True}


class ReviseRequest(BaseModel):
    project_id: str = Field(default="demo-project", alias="projectId")
    chapter_id: str | None = Field(default=None, alias="chapterId")
    source_text: str = Field(alias="sourceText")
    diagnosis: dict[str, Any] | None = None
    fusion_hints: dict[str, Any] = Field(default_factory=dict, alias="fusionHints")
    context_before: str | None = Field(default=None, alias="contextBefore")
    context_after: str | None = Field(default=None, alias="contextAfter")
    polish_intensity: Literal["light", "medium", "deep"] = Field(default="medium", alias="polishIntensity")
    style_profile_id: str | None = Field(default=None, alias="styleProfileId")
    review_advice: str | None = Field(default=None, alias="reviewAdvice")
    context: WorkspaceContext | None = None

    model_config = {"populate_by_name": True}


class ReviseResponse(BaseModel):
    revised_text: str = Field(alias="revisedText")
    change_summary: list[str] = Field(alias="changeSummary")
    used_material_ids: list[str] = Field(default_factory=list, alias="usedMaterialIds")
    risk_warnings: list[str] = Field(default_factory=list, alias="riskWarnings")

    model_config = {"populate_by_name": True}


class ProjectCreateRequest(BaseModel):
    name: str
    genre: str = ""
    state: str = "筹备中"
    story_core: str = Field(default="", alias="storyCore")

    model_config = {"populate_by_name": True}


class ProjectUpdateRequest(BaseModel):
    name: str | None = None
    genre: str | None = None
    state: str | None = None
    story_core: str | None = Field(default=None, alias="storyCore")

    model_config = {"populate_by_name": True}


class ProjectResponse(BaseModel):
    id: str
    name: str
    genre: str = ""
    state: str = ""
    story_core: str = Field(default="", alias="storyCore")
    # ── 架构重构（2026-07-07）：显式阶段真相源 ──
    # intake_status: not_started / in_progress / completed（探索对话是否完成）
    intake_status: str = Field(default="not_started", alias="intakeStatus")
    # current_phase: 显式存储的当前阶段；intake 未完成时可为 None
    current_phase: str | None = Field(default=None, alias="currentPhase")
    writing_params: dict[str, Any] = Field(default_factory=dict, alias="writingParams")
    updated_at: str = Field(default="", alias="updatedAt")
    updated_label: str = Field(default="刚刚更新", alias="updatedLabel")

    model_config = {"populate_by_name": True}


class ChapterCreateRequest(BaseModel):
    title: str
    chapter_order: int | None = Field(default=None, alias="chapterOrder")
    content: str = ""
    status: Literal["draft", "reviewing", "revised", "locked"] = "draft"
    volume_id: str | None = Field(default=None, alias="volumeId")

    model_config = {"populate_by_name": True}


class ChapterResponse(BaseModel):
    id: str
    project_id: str = Field(alias="projectId")
    title: str
    chapter_order: int = Field(alias="chapterOrder")
    word_count: int = Field(alias="wordCount")
    status: Literal["draft", "reviewing", "revised", "locked"] = "draft"
    content: str = ""
    content_loaded: bool = Field(default=True, alias="contentLoaded")
    volume_id: str | None = Field(default=None, alias="volumeId")
    updated_at: str = Field(default="", alias="updatedAt")

    model_config = {"populate_by_name": True}


class StoryAssetCreateRequest(BaseModel):
    type: Literal["story_core", "worldbuilding", "outline", "character", "foreshadow", "note"]
    title: str
    content: str = ""
    sort_order: int | None = Field(default=None, alias="sortOrder")

    model_config = {"populate_by_name": True}


class StoryAssetUpdateRequest(BaseModel):
    type: Literal["story_core", "worldbuilding", "outline", "character", "foreshadow", "note"] | None = None
    title: str | None = None
    content: str | None = None
    sort_order: int | None = Field(default=None, alias="sortOrder")

    model_config = {"populate_by_name": True}


class StoryAssetResponse(BaseModel):
    id: str
    project_id: str = Field(alias="projectId")
    type: Literal["story_core", "worldbuilding", "outline", "character", "foreshadow", "note", "specify", "plan", "constitution"]
    title: str
    content: str
    subtype: str = ""
    structured_data: dict = Field(default_factory=dict)
    sort_order: int = Field(default=0, alias="sortOrder")

    model_config = {"populate_by_name": True}


class ConversationMessageResponse(BaseModel):
    id: str
    conversation_id: str = Field(alias="conversationId")
    project_id: str = Field(alias="projectId")
    role: Literal["user", "assistant", "system"]
    content: str
    created_at: str = Field(alias="createdAt")
    metadata: dict[str, Any] = Field(default_factory=dict)

    model_config = {"populate_by_name": True}


class AgentRunResponse(BaseModel):
    id: str
    project_id: str = Field(alias="projectId")
    chapter_id: str | None = Field(default=None, alias="chapterId")
    kind: str
    status: Literal["running", "succeeded", "failed"]
    goal: str = ""
    result_summary: str = Field(default="", alias="resultSummary")
    created_at: str = Field(alias="createdAt")
    updated_at: str = Field(alias="updatedAt")

    model_config = {"populate_by_name": True}


class RevisionRecordResponse(BaseModel):
    id: str
    run_id: str = Field(alias="runId")
    project_id: str = Field(alias="projectId")
    chapter_id: str | None = Field(default=None, alias="chapterId")
    source_text: str = Field(alias="sourceText")
    revised_text: str = Field(alias="revisedText")
    change_summary: list[str] = Field(default_factory=list, alias="changeSummary")
    used_material_ids: list[str] = Field(default_factory=list, alias="usedMaterialIds")
    risk_warnings: list[str] = Field(default_factory=list, alias="riskWarnings")
    status: Literal["pending", "applied", "rejected", "rolled_back"] = "applied"
    scope: Literal["segment", "chapter"] = "chapter"
    before_snapshot: str = Field(default="", alias="beforeSnapshot")
    base_content_hash: str = Field(default="", alias="baseContentHash")
    applied_content_hash: str = Field(default="", alias="appliedContentHash")
    source_engine: str = Field(default="fusion", alias="sourceEngine")
    anchor_meta: dict[str, Any] = Field(default_factory=dict, alias="anchorMeta")
    polish_intensity: Literal["light", "medium", "deep"] = Field(default="medium", alias="polishIntensity")
    provenance: dict[str, Any] = Field(default_factory=dict)
    created_at: str = Field(alias="createdAt")
    updated_at: str = Field(default="", alias="updatedAt")

    model_config = {"populate_by_name": True}


class WorkspaceResponse(BaseModel):
    projects: list[ProjectResponse] = Field(default_factory=list)
    project: ProjectResponse
    chapters: list[ChapterResponse]
    active_chapter: ChapterResponse | None = Field(default=None, alias="activeChapter")
    story_assets: list[StoryAssetResponse] = Field(default_factory=list, alias="storyAssets")
    material_libraries: list[MaterialLibraryResponse] = Field(default_factory=list, alias="materialLibraries")
    available_material_libraries: list[MaterialLibraryResponse] = Field(default_factory=list, alias="availableMaterialLibraries")
    context: WorkspaceContext
    messages: list[ConversationMessageResponse] = Field(default_factory=list)
    has_more_messages: bool = Field(default=False, alias="hasMoreMessages")
    messages_before_cursor: str | None = Field(default=None, alias="messagesBeforeCursor")
    conversations: list[ConversationSummaryResponse] = Field(default_factory=list)
    agent_runs: list[AgentRunResponse] = Field(default_factory=list, alias="agentRuns")
    revisions: list[RevisionRecordResponse] = Field(default_factory=list)

    model_config = {"populate_by_name": True}


class ChatMessagesPageResponse(BaseModel):
    conversation_id: str = Field(alias="conversationId")
    messages: list[ConversationMessageResponse] = Field(default_factory=list)
    has_more: bool = Field(default=False, alias="hasMore")
    before_cursor: str | None = Field(default=None, alias="beforeCursor")

    model_config = {"populate_by_name": True}


class MemorySyncStatusResponse(BaseModel):
    project_id: str = Field(alias="projectId")
    chapter_id: str = Field(alias="chapterId")
    status: Literal["idle", "pending", "syncing", "synced", "failed", "skipped_unconfigured"] = "idle"
    updated_at: str = Field(default="", alias="updatedAt")
    error: str | None = None

    model_config = {"populate_by_name": True}


class WorkspaceContextUpdateRequest(BaseModel):
    active_panel: str | None = Field(default=None, alias="activePanel")
    chapter_id: str | None = Field(default=None, alias="chapterId")
    conversation_id: str | None = Field(default=None, alias="conversationId")
    selected_text: str | None = Field(default=None, alias="selectedText")
    selected_paragraph_ids: list[str] | None = Field(default=None, alias="selectedParagraphIds")
    active_material_library_ids: list[str] | None = Field(default=None, alias="activeMaterialLibraryIds")
    active_agent_run_id: str | None = Field(default=None, alias="activeAgentRunId")

    model_config = {"populate_by_name": True}


class ChapterUpdateRequest(BaseModel):
    content: str | None = None
    status: Literal["draft", "reviewing", "revised", "locked"] | None = None
    title: str | None = None
    chapter_order: int | None = Field(default=None, alias="chapterOrder", ge=1)
    volume_id: str | None = Field(default=None, alias="volumeId")

    model_config = {"populate_by_name": True}

    @field_validator("title")
    @classmethod
    def _validate_title(cls, value: str | None) -> str | None:
        if value is None:
            return None
        stripped = value.strip()
        if not stripped or len(stripped) > 120:
            raise ValueError("章节标题需在 1～120 字之间")
        return stripped


class ChatMessageRequest(BaseModel):
    project_id: str = Field(default="demo-project", alias="projectId")
    chapter_id: str | None = Field(default=None, alias="chapterId")
    conversation_id: str | None = Field(default=None, alias="conversationId")
    content: str
    context: WorkspaceContext | None = None

    model_config = {"populate_by_name": True}


class ChatMessageResponse(BaseModel):
    user_message: ConversationMessageResponse = Field(alias="userMessage")
    assistant_message: ConversationMessageResponse = Field(alias="assistantMessage")
    agent_run: AgentRunResponse | None = Field(default=None, alias="agentRun")
    workspace: WorkspaceResponse

    model_config = {"populate_by_name": True}


class DiagnoseWorkflowRequest(BaseModel):
    project_id: str = Field(default="demo-project", alias="projectId")
    chapter_id: str | None = Field(default=None, alias="chapterId")
    source_text: str = Field(alias="sourceText")
    paragraph_ids: list[str] = Field(default_factory=list, alias="paragraphIds")
    user_goal: str = Field(default="降低 AI 味，增强吸引力", alias="userGoal")
    context: WorkspaceContext | None = None

    model_config = {"populate_by_name": True}


class DiagnoseWorkflowResponse(BaseModel):
    run: AgentRunResponse
    diagnosis: DiagnoseResponse
    workspace: WorkspaceResponse

    model_config = {"populate_by_name": True}


class FusionWorkflowRequest(BaseModel):
    project_id: str = Field(default="demo-project", alias="projectId")
    chapter_id: str | None = Field(default=None, alias="chapterId")
    source_text: str = Field(alias="sourceText")
    paragraph_ids: list[str] = Field(default_factory=list, alias="paragraphIds")
    user_goal: str = Field(default="降低 AI 味，融合素材修订", alias="userGoal")
    library_ids: list[str] = Field(default_factory=list, alias="libraryIds")
    context_before: str | None = Field(default=None, alias="contextBefore")
    context_after: str | None = Field(default=None, alias="contextAfter")
    polish_intensity: Literal["light", "medium", "deep"] = Field(default="medium", alias="polishIntensity")
    style_profile_id: str | None = Field(default=None, alias="styleProfileId")
    review_advice: str | None = Field(default=None, alias="reviewAdvice")
    context: WorkspaceContext | None = None

    model_config = {"populate_by_name": True}


class FusionWorkflowResponse(BaseModel):
    run: AgentRunResponse
    diagnosis: DiagnoseResponse
    material_result: MaterialSearchResponse = Field(alias="materialResult")
    revision: ReviseResponse
    revision_record: RevisionRecordResponse = Field(alias="revisionRecord")
    workspace: WorkspaceResponse

    model_config = {"populate_by_name": True}


# ─── 章节生成（里程碑 2 创作链） ──────────────────────────


class ChapterSummaryResponse(BaseModel):
    """章节摘要（里程碑 3 L4 滚动记忆）。"""

    chapter_id: str = Field(alias="chapterId")
    project_id: str = Field(alias="projectId")
    summary: str = ""
    key_events: list[str] = Field(default_factory=list, alias="keyEvents")
    characters_present: list[str] = Field(default_factory=list, alias="charactersPresent")
    foreshadowing_progress: list[dict] = Field(default_factory=list, alias="foreshadowingProgress")
    token_count: int = Field(default=0, alias="tokenCount")
    source_text_length: int = Field(default=0, alias="sourceTextLength")
    source: str = "auto"
    content_hash: str = Field(default="", alias="contentHash")

    model_config = {"populate_by_name": True}


class ContextPreviewSection(BaseModel):
    """装配上下文预览：单段。"""

    key: str
    label: str
    text: str
    tokens: int

    model_config = {"populate_by_name": True}


class ContextPreview(BaseModel):
    """装配上下文预览：分段 + 总 token 估算。"""

    sections: list[ContextPreviewSection] = Field(default_factory=list)
    total_tokens: int = Field(default=0, alias="totalTokens")

    model_config = {"populate_by_name": True}


# ─── 章节生成（里程碑 2 创作链） ──────────────────────────


class GenerateChapterRequest(BaseModel):
    project_id: str = Field(alias="projectId")
    after_chapter_id: str | None = Field(default=None, alias="afterChapterId")
    target_chapter_id: str | None = Field(default=None, alias="targetChapterId")
    user_goal: str | None = Field(default=None, alias="userGoal")
    context: WorkspaceContext | None = None

    model_config = {"populate_by_name": True}


class GenerateChapterResponse(BaseModel):
    chapter: ChapterResponse | None = None
    content: str = ""
    source: str = ""  # "llm" | "fallback"
    context_assembled: bool = Field(default=False, alias="contextAssembled")
    context_preview: ContextPreview | None = Field(default=None, alias="contextPreview")

    model_config = {"populate_by_name": True}


# ─── 大纲生成（里程碑 2） ────────────────────────────────


class GenerateOutlineRequest(BaseModel):
    project_id: str = Field(alias="projectId")
    target_count: int = Field(default=10, alias="targetCount")
    user_goal: str | None = Field(default=None, alias="userGoal")

    model_config = {"populate_by_name": True}


class OutlineItem(BaseModel):
    chapter: int | None = None
    chapter_id: str | None = Field(default=None, alias="chapterId")
    title: str = ""
    summary: str = ""
    key_events: list[str] = Field(default_factory=list, alias="keyEvents")

    model_config = {"populate_by_name": True}


class GenerateOutlineResponse(BaseModel):
    outline: list[OutlineItem] = Field(default_factory=list)
    asset_id: str | None = Field(default=None, alias="assetId")
    source: str = ""  # "llm" | "fallback" | "error"
    message: str = ""

    model_config = {"populate_by_name": True}


# ─── 章节排序 / 状态切换 ───────────────────────────────────


class ChapterReorderRequest(BaseModel):
    chapter_ids: list[str] = Field(alias="chapterIds")

    model_config = {"populate_by_name": True}


class ChapterStatusUpdateRequest(BaseModel):
    status: Literal["draft", "reviewing", "revised", "locked"]

    model_config = {"populate_by_name": True}


# ─── 一致性 / 查询 / 伏笔（里程碑 4 知识系统） ───────────────


class IssueModel(BaseModel):
    """一致性问题（dataclass Issue 的 Pydantic 投影）。"""

    severity: str = "info"
    message: str = ""

    model_config = {"populate_by_name": True}


class VerifyResponse(BaseModel):
    """一致性检查响应。"""

    issues: list[IssueModel] = Field(default_factory=list)

    model_config = {"populate_by_name": True}


class KnowledgeQueryRequest(BaseModel):
    """知识库自然语言查询请求。"""

    question: str

    model_config = {"populate_by_name": True}


class KnowledgeQueryResponse(BaseModel):
    """知识库查询响应。"""

    answer: str = ""

    model_config = {"populate_by_name": True}


class ForeshadowingEventResponse(BaseModel):
    """单条伏笔事件。"""

    id: str
    chapter_id: str = Field(alias="chapterId")
    chapter_order: int | None = Field(default=None, alias="chapterOrder")
    action: str
    description: str
    foreshadow_id: str | None = Field(default=None, alias="foreshadowId")
    sync_status: str = Field(default="pending", alias="syncStatus")

    model_config = {"populate_by_name": True}


class ForeshadowingTrackingResponse(BaseModel):
    """伏笔追踪：全部事件 + 未回收事件。"""

    events: list[ForeshadowingEventResponse] = Field(default_factory=list)
    unresolved: list[ForeshadowingEventResponse] = Field(default_factory=list)

    model_config = {"populate_by_name": True}


# ─── 里程碑 5-2：资产层级模型 ──────────────────────────────
class _HierBase(BaseModel):
    """层级资产公共基类：populate_by_name + 允许 extra 字段（service 按列名白名单入库）。"""

    model_config = {"populate_by_name": True, "extra": "allow"}


class VolumeResponse(_HierBase):
    id: str
    project_id: str = Field(alias="projectId")
    volume_order: int = Field(default=1, alias="volumeOrder")
    title: str = ""
    volume_function: str = Field(default="", alias="volumeFunction")
    start_state: str = Field(default="", alias="startState")
    volume_goal: str = Field(default="", alias="volumeGoal")
    volume_obstacle: str = Field(default="", alias="volumeObstacle")
    climax_payoff: str = Field(default="", alias="climaxPayoff")
    volume_end_change: str = Field(default="", alias="volumeEndChange")


class VolumeUpsertRequest(_HierBase):
    title: str | None = None
    volume_order: int | None = Field(default=None, alias="volumeOrder")


class CharacterResponse(_HierBase):
    id: str
    project_id: str = Field(alias="projectId")
    name: str
    aliases: list[str] = Field(default_factory=list)
    story_role: str = Field(default="supporting", alias="storyRole")
    faction: str = ""
    primary_function: str = Field(default="", alias="primaryFunction")
    external_goal: str = Field(default="", alias="externalGoal")
    internal_gap: str = Field(default="", alias="internalGap")
    fear_loss: str = Field(default="", alias="fearLoss")
    false_belief: str = Field(default="", alias="falseBelief")
    true_need: str = Field(default="", alias="trueNeed")
    default_strategy: str = Field(default="", alias="defaultStrategy")
    decision_bias: str = Field(default="", alias="decisionBias")
    bottom_line: str = Field(default="", alias="bottomLine")
    arc_start: str = Field(default="", alias="arcStart")
    arc_vol1: str = Field(default="", alias="arcVol1")
    arc_mid: str = Field(default="", alias="arcMid")
    arc_end: str = Field(default="", alias="arcEnd")
    sort_order: int = Field(default=0, alias="sortOrder")


class CharacterUpsertRequest(_HierBase):
    name: str | None = None
    story_role: str | None = Field(default=None, alias="storyRole")


class CharacterRelationshipResponse(_HierBase):
    id: str
    project_id: str = Field(alias="projectId")
    character_id_a: str = Field(alias="characterIdA")
    character_id_b: str = Field(alias="characterIdB")
    rel_type: str = Field(default="other", alias="relType")
    rel_label: str = Field(default="", alias="relLabel")
    description: str = ""
    interest: str = ""
    emotion: str = ""
    power: str = ""
    information: str = ""
    strength: int = 0
    tension: int = 0
    bidirectional: bool = True
    status: str = "active"


class CharacterRelationshipUpsertRequest(_HierBase):
    character_id_a: str | None = Field(default=None, alias="characterIdA")
    character_id_b: str | None = Field(default=None, alias="characterIdB")
    rel_type: str | None = Field(default=None, alias="relType")


class CharacterStateResponse(_HierBase):
    id: str
    project_id: str = Field(alias="projectId")
    character_id: str = Field(alias="characterId")
    chapter_id: str = Field(alias="chapterId")
    current_identity: str = Field(default="", alias="currentIdentity")
    current_goal: str = Field(default="", alias="currentGoal")
    current_location: str = Field(default="", alias="currentLocation")
    current_status: str = Field(default="", alias="currentStatus")
    current_resource: str = Field(default="", alias="currentResource")
    current_resources: str = Field(default="", alias="currentResources")
    current_relationship_change: str = Field(default="", alias="currentRelationshipChange")
    current_public_image: str = Field(default="", alias="currentPublicImage")
    public_image: str = Field(default="", alias="publicImage")
    current_secret: str = Field(default="", alias="currentSecret")
    is_flashback: bool = Field(default=False, alias="isFlashback")
    updated_at: str = Field(default="", alias="updatedAt")


class ChapterOutlineResponse(_HierBase):
    chapter_id: str = Field(alias="chapterId")
    project_id: str = Field(alias="projectId")
    chapter_function: str = Field(default="", alias="chapterFunction")
    protagonist_goal: str = Field(default="", alias="protagonistGoal")
    external_obstacle: str = Field(default="", alias="externalObstacle")
    internal_obstacle: str = Field(default="", alias="internalObstacle")
    scene_sequence: list = Field(default_factory=list, alias="sceneSequence")
    info_release: list = Field(default_factory=list, alias="infoRelease")
    payoff_beat: str = Field(default="", alias="payoffBeat")
    foreshadow_actions: list = Field(default_factory=list, alias="foreshadowActions")
    chapter_end_hook: str = Field(default="", alias="chapterEndHook")
    state_change: str = Field(default="", alias="stateChange")
    participants: list = Field(default_factory=list)
    writing_params_override: dict[str, Any] = Field(default_factory=dict, alias="writingParamsOverride")
    status: str = "draft"


class ChapterOutlineUpsertRequest(_HierBase):
    """章纲 upsert：字段全部走 extra 允许，service 按列名白名单入库。"""


class ForeshadowResponse(_HierBase):
    id: str
    project_id: str = Field(alias="projectId")
    code: str = ""
    layer: str = "mid"
    foreshadow_type: str = Field(default="", alias="foreshadowType")
    title: str = ""
    surface_trace: str = Field(default="", alias="surfaceTrace")
    true_pointer: str = Field(default="", alias="truePointer")
    misdirection: str = ""
    bound_characters: list[str] = Field(default_factory=list, alias="boundCharacters")
    bound_world_rule: str = Field(default="", alias="boundWorldRule")
    resolve_target_emotion: str = Field(default="", alias="resolveTargetEmotion")
    status: str = "untriggered"
    planted_chapter_id: str | None = Field(default=None, alias="plantedChapterId")
    advance_nodes: list = Field(default_factory=list, alias="advanceNodes")
    target_resolve_chapter_id: str | None = Field(default=None, alias="targetResolveChapterId")
    actual_resolve_chapter_id: str | None = Field(default=None, alias="actualResolveChapterId")
    sort_order: int = Field(default=0, alias="sortOrder")


class ForeshadowUpsertRequest(_HierBase):
    title: str | None = None
    code: str | None = None
    layer: str | None = None
    status: str | None = None


# ─── stage-gate 阶段门（P2-6） ────────────────────────────


class PhaseStatusItem(BaseModel):
    """单个创作阶段的状态（v4：5 态 + missing/allowedTools/threshold）。"""

    key: str
    label: str
    status: Literal["done", "in_progress", "blocked", "locked", "todo"] = "todo"
    missing: list[str] = Field(default_factory=list)
    allowed_tools: list[str] = Field(default_factory=list, alias="allowedTools")
    threshold: int = 0

    model_config = {"populate_by_name": True}


class PhaseStatusResponse(BaseModel):
    """项目创作阶段门总览（v4：9 道门 + 5 态 + 当前阶段缺失/工具/评分）。"""

    phases: list[PhaseStatusItem] = Field(default_factory=list)
    current_phase: str | None = Field(default=None, alias="currentPhase")
    intake_status: str = Field(default="not_started", alias="intakeStatus")
    completion: int = 0
    ready: bool = False
    current_missing: list[str] = Field(default_factory=list, alias="currentMissing")
    current_allowed_tools: list[str] = Field(default_factory=list, alias="currentAllowedTools")
    score: dict | None = None

    model_config = {"populate_by_name": True}


# ─── v1.2 动态记忆、时间线、词条百科、伏笔审批 ───────────────────


class EffectiveCharacterStateResponse(_HierBase):
    """截至第 N-1 章跨章回溯后的角色当前有效状态快照（B-02）。"""

    character_id: str = Field(alias="characterId")
    name: str = ""
    story_role: str = Field(default="supporting", alias="storyRole")
    chapter_id: str | None = Field(default=None, alias="chapterId")
    last_updated_chapter_order: int | None = Field(default=None, alias="lastUpdatedChapterOrder")
    current_identity: str = Field(default="", alias="currentIdentity")
    current_goal: str = Field(default="", alias="currentGoal")
    current_location: str = Field(default="", alias="currentLocation")
    current_status: str = Field(default="", alias="currentStatus")
    current_resource: str = Field(default="", alias="currentResource")
    current_resources: str = Field(default="", alias="currentResources")
    current_relationship_change: str = Field(default="", alias="currentRelationshipChange")
    current_public_image: str = Field(default="", alias="currentPublicImage")
    public_image: str = Field(default="", alias="publicImage")
    current_secret: str = Field(default="", alias="currentSecret")
    is_flashback: bool = Field(default=False, alias="isFlashback")
    is_deceased: bool = Field(default=False, alias="isDeceased")
    field_sources: dict[str, int] = Field(default_factory=dict, alias="fieldSources")
    updated_at: str = Field(default="", alias="updatedAt")


class TimelineEventUpsertRequest(BaseModel):
    story_time: str = Field(default="", alias="storyTime")
    chapter_id: str | None = Field(default=None, alias="chapterId")
    chapter_order: int | None = Field(default=None, alias="chapterOrder")
    title: str | None = None
    description: str = ""
    participants: list[str] = Field(default_factory=list)
    impact: str = ""
    sort_order: int | None = Field(default=None, alias="sortOrder")

    model_config = {"populate_by_name": True}

    @field_validator("title")
    @classmethod
    def _validate_title(cls, value: str | None) -> str | None:
        if value is None:
            return None
        stripped = value.strip()
        if not stripped or len(stripped) > 120:
            raise ValueError("时间线事件标题需在 1～120 字之间")
        return stripped

    @field_validator("story_time")
    @classmethod
    def _validate_story_time(cls, value: str) -> str:
        stripped = (value or "").strip()
        if len(stripped) > 60:
            raise ValueError("故事内时间不能超过 60 字")
        return stripped


class TimelineEventCreateRequest(TimelineEventUpsertRequest):
    title: str

    @field_validator("title")
    @classmethod
    def _validate_required_title(cls, value: str) -> str:
        stripped = (value or "").strip()
        if not stripped or len(stripped) > 120:
            raise ValueError("时间线事件标题需在 1～120 字之间")
        return stripped


class TimelineEventResponse(BaseModel):
    id: str
    project_id: str = Field(alias="projectId")
    story_time: str = Field(default="", alias="storyTime")
    chapter_id: str | None = Field(default=None, alias="chapterId")
    chapter_order: int | None = Field(default=None, alias="chapterOrder")
    title: str
    description: str = ""
    participants: list[str] = Field(default_factory=list)
    impact: str = ""
    sort_order: int = Field(default=0, alias="sortOrder")
    created_at: str = Field(default="", alias="createdAt")
    updated_at: str = Field(default="", alias="updatedAt")

    model_config = {"populate_by_name": True}


class LoreEntryUpsertRequest(BaseModel):
    category: str | None = None
    name: str | None = None
    aliases: list[str] | None = None
    summary: str | None = None
    detail: str | None = None
    is_core_rule: bool | None = Field(default=None, alias="isCoreRule")
    tags: list[str] | None = None
    sort_order: int | None = Field(default=None, alias="sortOrder")

    model_config = {"populate_by_name": True}

    @field_validator("name")
    @classmethod
    def _validate_name(cls, value: str | None) -> str | None:
        if value is None:
            return None
        stripped = value.strip()
        if not stripped or len(stripped) > 80:
            raise ValueError("词条名称需在 1～80 字之间")
        return stripped


class LoreEntryCreateRequest(LoreEntryUpsertRequest):
    category: str = "other"
    name: str
    aliases: list[str] = Field(default_factory=list)
    summary: str = ""
    detail: str = ""
    is_core_rule: bool = Field(default=False, alias="isCoreRule")
    tags: list[str] = Field(default_factory=list)

    @field_validator("name")
    @classmethod
    def _validate_required_name(cls, value: str) -> str:
        stripped = (value or "").strip()
        if not stripped or len(stripped) > 80:
            raise ValueError("词条名称需在 1～80 字之间")
        return stripped


class LoreEntryResponse(BaseModel):
    id: str
    project_id: str = Field(alias="projectId")
    category: str = "other"
    name: str
    aliases: list[str] = Field(default_factory=list)
    summary: str = ""
    detail: str = ""
    is_core_rule: bool = Field(default=False, alias="isCoreRule")
    tags: list[str] = Field(default_factory=list)
    sort_order: int = Field(default=0, alias="sortOrder")
    created_at: str = Field(default="", alias="createdAt")
    updated_at: str = Field(default="", alias="updatedAt")

    model_config = {"populate_by_name": True}


class ForeshadowEventResolveSyncRequest(BaseModel):
    action: Literal["confirm_resolve", "mark_advancing", "link", "promote", "ignore"]
    foreshadow_id: str | None = Field(default=None, alias="foreshadowId")
    title: str | None = None
    layer: str | None = None

    model_config = {"populate_by_name": True}


# ─── v1.2 段落级 Patch、红绿 Diff 审阅与修订分页（M2-2 + B-04） ────


class SegmentPatchItem(BaseModel):
    mode: Literal["paragraph_index", "anchor_text"] = "paragraph_index"
    paragraph_index: int | None = Field(default=None, alias="paragraphIndex", ge=1)
    anchor_text: str | None = Field(default=None, alias="anchorText")
    context_before: str | None = Field(default=None, alias="contextBefore")
    context_after: str | None = Field(default=None, alias="contextAfter")
    replacement_text: str = Field(default="", alias="replacementText")

    model_config = {"populate_by_name": True}


class PatchChapterSegmentRequest(BaseModel):
    mode: Literal["paragraph_index", "anchor_text"] = "paragraph_index"
    paragraph_index: int | None = Field(default=None, alias="paragraphIndex", ge=1)
    anchor_text: str | None = Field(default=None, alias="anchorText")
    context_before: str | None = Field(default=None, alias="contextBefore")
    context_after: str | None = Field(default=None, alias="contextAfter")
    replacement_text: str = Field(default="", alias="replacementText")
    patches: list[SegmentPatchItem] | None = None
    reason: str = ""
    apply_mode: Literal["candidate", "direct"] = Field(default="candidate", alias="applyMode")

    model_config = {"populate_by_name": True}


class DiffSpan(BaseModel):
    op: Literal["equal", "delete", "insert"]
    text: str

    model_config = {"populate_by_name": True}


class DiffHunk(BaseModel):
    id: str
    op: Literal["replace", "delete", "insert"]
    paragraph_index: int = Field(alias="paragraphIndex")
    orig_start: int = Field(alias="origStart")
    orig_end: int = Field(alias="origEnd")
    new_start: int = Field(alias="newStart")
    new_end: int = Field(alias="newEnd")
    original_paragraphs: list[str] = Field(default_factory=list, alias="originalParagraphs")
    revised_paragraphs: list[str] = Field(default_factory=list, alias="revisedParagraphs")
    original_text: str = Field(default="", alias="originalText")
    revised_text: str = Field(default="", alias="revisedText")
    context_before: list[str] = Field(default_factory=list, alias="contextBefore")
    context_after: list[str] = Field(default_factory=list, alias="contextAfter")
    inline_spans: list[DiffSpan] = Field(default_factory=list, alias="inlineSpans")
    default_accepted: bool = Field(default=True, alias="defaultAccepted")
    plagiarism_level: Literal["safe", "medium", "high"] = Field(default="safe", alias="plagiarismLevel")
    plagiarism_matches: list[dict[str, Any]] = Field(default_factory=list, alias="plagiarismMatches")

    model_config = {"populate_by_name": True}


class DiffStats(BaseModel):
    original_chars: int = Field(default=0, alias="originalChars")
    revised_chars: int = Field(default=0, alias="revisedChars")
    delta_chars: int = Field(default=0, alias="deltaChars")
    drop_ratio_pct: float = Field(default=0.0, alias="dropRatioPct")
    hunk_count: int = Field(default=0, alias="hunkCount")
    unchanged_paragraphs: int = Field(default=0, alias="unchangedParagraphs")

    model_config = {"populate_by_name": True}


class RevisionDiffResponse(BaseModel):
    revision_id: str = Field(alias="revisionId")
    chapter_id: str | None = Field(default=None, alias="chapterId")
    status: str = "pending"
    scope: str = "chapter"
    source_engine: str = Field(default="fusion", alias="sourceEngine")
    hunks: list[DiffHunk] = Field(default_factory=list)
    original_paragraphs: list[str] = Field(default_factory=list, alias="originalParagraphs")
    revised_paragraphs: list[str] = Field(default_factory=list, alias="revisedParagraphs")
    has_conflict: bool = Field(default=False, alias="hasConflict")
    base_content_hash: str = Field(default="", alias="baseContentHash")
    current_content_hash: str = Field(default="", alias="currentContentHash")
    word_drop_triggered: bool = Field(default=False, alias="wordDropTriggered")
    stats: DiffStats = Field(default_factory=DiffStats)
    polish_intensity: str = Field(default="medium", alias="polishIntensity")
    provenance: dict[str, Any] = Field(default_factory=dict)

    model_config = {"populate_by_name": True}


class PatchChapterSegmentResponse(BaseModel):
    ok: bool = True
    revision: RevisionRecordResponse
    diff: RevisionDiffResponse
    applied: bool = False
    chapter: ChapterResponse | None = None

    model_config = {"populate_by_name": True}


class RevisionListPageResponse(BaseModel):
    items: list[RevisionRecordResponse] = Field(default_factory=list)
    has_more: bool = Field(default=False, alias="hasMore")
    before_cursor: str | None = Field(default=None, alias="beforeCursor")
    total: int = 0

    model_config = {"populate_by_name": True}


class RevisionApplyRequest(BaseModel):
    accepted_hunk_ids: list[str] | None = Field(default=None, alias="acceptedHunkIds")
    force: bool = False
    force_overwrite: bool = Field(default=False, alias="forceOverwrite")

    model_config = {"populate_by_name": True}


class RevisionRollbackRequest(BaseModel):
    force: bool = False
    force_overwrite: bool = Field(default=False, alias="forceOverwrite")

    model_config = {"populate_by_name": True}

    @property
    def effective_force(self) -> bool:
        return bool(self.force or self.force_overwrite)


class RevisionActionResponse(BaseModel):
    revision: RevisionRecordResponse
    chapter: ChapterResponse | None = None

    model_config = {"populate_by_name": True}


# ─── v1.2 多会话管理（M2-4） ───────────────────────────────


class ConversationSummaryResponse(BaseModel):
    id: str
    project_id: str = Field(alias="projectId")
    title: str = ""
    message_count: int = Field(default=0, alias="messageCount")
    created_at: str = Field(default="", alias="createdAt")
    updated_at: str = Field(default="", alias="updatedAt")

    model_config = {"populate_by_name": True}


WorkspaceResponse.model_rebuild()


class ConversationCreateRequest(BaseModel):
    title: str | None = None

    model_config = {"populate_by_name": True}


class ConversationRenameRequest(BaseModel):
    title: str

    model_config = {"populate_by_name": True}

    @field_validator("title")
    @classmethod
    def _validate_title(cls, value: str) -> str:
        stripped = (value or "").strip()
        if not stripped or len(stripped) > 60:
            raise ValueError("对话标题需在 1～60 字之间")
        return stripped


class ConversationDeleteResponse(BaseModel):
    status: str = "deleted"
    active_conversation_id: str = Field(alias="activeConversationId")

    model_config = {"populate_by_name": True}


# ─── v1.2 老书 .txt 自动分章导入（M2-4 + B-05） ───────────────────


class TxtImportPreviewChapter(BaseModel):
    temp_id: str = Field(alias="tempId")
    volume_title: str | None = Field(default=None, alias="volumeTitle")
    title: str
    char_count: int = Field(default=0, alias="charCount")
    preview_snippet: str = Field(default="", alias="previewSnippet")
    warning: str | None = None
    is_short_or_notice: bool = Field(default=False, alias="isShortOrNotice")

    model_config = {"populate_by_name": True}


class TxtImportPreviewResponse(BaseModel):
    preview_id: str = Field(alias="previewId")
    book_name: str = Field(alias="bookName")
    encoding: str
    total_chars: int = Field(default=0, alias="totalChars")
    volume_count: int = Field(default=0, alias="volumeCount")
    chapter_count: int = Field(default=0, alias="chapterCount")
    used_fallback_split: bool = Field(default=False, alias="usedFallbackSplit")
    has_detected_headings: bool = Field(default=True, alias="hasDetectedHeadings")
    chapters: list[TxtImportPreviewChapter] = Field(default_factory=list)

    model_config = {"populate_by_name": True}


class TxtImportCommitChapterItem(BaseModel):
    temp_id: str = Field(alias="tempId")
    included: bool = True
    title: str
    volume_title: str | None = Field(default=None, alias="volumeTitle")
    merge_with_prev: bool = Field(default=False, alias="mergeWithPrev")

    model_config = {"populate_by_name": True}


class TxtImportCommitRequest(BaseModel):
    preview_id: str = Field(alias="previewId")
    name: str
    genre: str = ""
    state: str = "连载中"
    split_mode: Literal["detected", "single", "chunk"] | None = Field(default=None, alias="splitMode")
    chapters: list[TxtImportCommitChapterItem] = Field(default_factory=list)

    model_config = {"populate_by_name": True}


# ─── v1.3 Feature Flags、防洗稿、原文双提炼、网文参数、主编审稿与本地统计 ──────────


class FeatureFlagsResponse(BaseModel):
    auto_memory_sync: bool = Field(default=True, alias="autoMemorySync")
    word_count_drop_guard: bool = Field(default=True, alias="wordCountDropGuard")
    word_count_drop_threshold_pct: int = Field(default=40, alias="wordCountDropThresholdPct", ge=20, le=70)
    llm_deep_extraction: bool = Field(default=True, alias="llmDeepExtraction")
    plagiarism_guard: bool = Field(default=True, alias="plagiarismGuard")
    plagiarism_auto_rewrite: bool = Field(default=True, alias="plagiarismAutoRewrite")
    plagiarism_max_consecutive_chars: int = Field(default=12, alias="plagiarismMaxConsecutiveChars", ge=8, le=20)
    auto_follow_canvas: bool = Field(default=True, alias="autoFollowCanvas")
    editor_review_enabled: bool = Field(default=True, alias="editorReviewEnabled")

    model_config = {"populate_by_name": True}


class FeatureFlagsUpdateRequest(BaseModel):
    auto_memory_sync: bool | None = Field(default=None, alias="autoMemorySync")
    word_count_drop_guard: bool | None = Field(default=None, alias="wordCountDropGuard")
    word_count_drop_threshold_pct: int | None = Field(default=None, alias="wordCountDropThresholdPct", ge=20, le=70)
    llm_deep_extraction: bool | None = Field(default=None, alias="llmDeepExtraction")
    plagiarism_guard: bool | None = Field(default=None, alias="plagiarismGuard")
    plagiarism_auto_rewrite: bool | None = Field(default=None, alias="plagiarismAutoRewrite")
    plagiarism_max_consecutive_chars: int | None = Field(default=None, alias="plagiarismMaxConsecutiveChars", ge=8, le=20)
    auto_follow_canvas: bool | None = Field(default=None, alias="autoFollowCanvas")
    editor_review_enabled: bool | None = Field(default=None, alias="editorReviewEnabled")

    model_config = {"populate_by_name": True}


class PlagiarismMatchItem(BaseModel):
    source_type: Literal["style", "material"] = Field(default="material", alias="sourceType")
    source_name: str = Field(default="", alias="sourceName")
    matched_text: str = Field(default="", alias="matchedText")
    snippet: str = Field(default="")
    char_len: int = Field(default=0, alias="charLen")
    paragraph_index: int = Field(default=1, alias="paragraphIndex")
    scene_type: str = Field(default="", alias="sceneType")

    model_config = {"populate_by_name": True}


class PlagiarismGuardReport(BaseModel):
    level: Literal["safe", "medium", "high"] = "safe"
    max_consecutive_chars: int = Field(default=0, alias="maxConsecutiveChars")
    overlap_ratio: float = Field(default=0.0, alias="overlapRatio")
    auto_rewritten: bool = Field(default=False, alias="autoRewritten")
    threshold_chars: int = Field(default=12, alias="thresholdChars")
    short_text_exempt: bool = Field(default=False, alias="shortTextExempt")
    guard_disabled: bool = Field(default=False, alias="guardDisabled")
    matches: list[PlagiarismMatchItem] = Field(default_factory=list)

    model_config = {"populate_by_name": True}


class SourceExtractItemPreview(BaseModel):
    temp_id: str = Field(alias="tempId")
    category: str
    text: str
    usage: str = ""
    pain_points: list[str] = Field(default_factory=list, alias="painPoints")
    avoid_ai_words: str = Field(default="", alias="avoidAiWords")
    quality_score: int = Field(default=60, alias="qualityScore")
    copy_risk: Literal["low", "medium", "high", "unknown"] = Field(default="low", alias="copyRisk")
    is_noise: bool = Field(default=False, alias="isNoise")
    noise_reason: str = Field(default="", alias="noiseReason")
    selected: bool = True

    model_config = {"populate_by_name": True}


class SourceExtractPreviewResponse(BaseModel):
    preview_id: str = Field(alias="previewId")
    mode: Literal["rule", "llm"] = "rule"
    source_name: str = Field(default="", alias="sourceName")
    char_count: int = Field(default=0, alias="charCount")
    llm_candidate_count: int = Field(default=0, alias="llmCandidateCount")
    style_preview: dict[str, Any] | None = Field(default=None, alias="stylePreview")
    material_items: list[SourceExtractItemPreview] = Field(default_factory=list, alias="materialItems")
    category_counts: dict[str, int] = Field(default_factory=dict, alias="categoryCounts")
    noise_count: int = Field(default=0, alias="noiseCount")
    llm_fallback_suggested: bool = Field(default=False, alias="llmFallbackSuggested")
    llm_warning: str | None = Field(default=None, alias="llmWarning")

    model_config = {"populate_by_name": True}


class SourceExtractCommitItem(BaseModel):
    temp_id: str = Field(alias="tempId")
    selected: bool = True
    category: str
    text: str
    usage: str = ""
    pain_points: list[str] = Field(default_factory=list, alias="painPoints")
    avoid_ai_words: str = Field(default="", alias="avoidAiWords")

    model_config = {"populate_by_name": True}

    @field_validator("avoid_ai_words", mode="before")
    @classmethod
    def _coerce_avoid_ai_words(cls, value: Any) -> str:
        if value is None:
            return ""
        if isinstance(value, list):
            parts = [str(v).strip() for v in value if str(v).strip()]
            return "、".join(parts)
        return str(value).strip()


class SourceExtractCommitRequest(BaseModel):
    preview_id: str = Field(alias="previewId")
    project_id: str | None = Field(default=None, alias="projectId")
    auto_bind_to_project: bool = Field(default=True, alias="autoBindToProject")
    extract_style: bool = Field(default=True, alias="extractStyle")
    style_name: str | None = Field(default=None, alias="styleName")
    extract_materials: bool = Field(default=True, alias="extractMaterials")
    library_name: str | None = Field(default=None, alias="libraryName")
    items: list[SourceExtractCommitItem] = Field(default_factory=list)

    model_config = {"populate_by_name": True}


class SourceExtractCommitResponse(BaseModel):
    ok: bool = True
    style_profile: dict[str, Any] | None = Field(default=None, alias="styleProfile")
    material_library: MaterialLibraryResponse | None = Field(default=None, alias="materialLibrary")
    bound_to_project: bool = Field(default=False, alias="boundToProject")

    model_config = {"populate_by_name": True}


class MaterialStarRequest(BaseModel):
    starred: bool

    model_config = {"populate_by_name": True}


class MaterialStarResponse(BaseModel):
    id: str
    is_starred: bool = Field(alias="isStarred")

    model_config = {"populate_by_name": True}


class RewritePlagiarismRequest(BaseModel):
    hunk_ids: list[str] | None = Field(default=None, alias="hunkIds")

    model_config = {"populate_by_name": True}


class RewritePlagiarismResponse(BaseModel):
    revision: RevisionRecordResponse
    diff: RevisionDiffResponse

    model_config = {"populate_by_name": True}


# ─── v1.3 网文创作参数（M3-2） ────────────────────────────────────


class WritingParamsModel(BaseModel):
    target_words_per_chapter: int = Field(default=3000, alias="targetWordsPerChapter", ge=500, le=15000)
    pov_mode: str = Field(default="third_limited", alias="povMode")
    pov_character_name: str = Field(default="", alias="povCharacterName", max_length=40)
    platform_pacing: str = Field(default="custom", alias="platformPacing")
    golden_three_chapters_guard: bool = Field(default=True, alias="goldenThreeChaptersGuard")
    custom_style_note: str = Field(default="", alias="customStyleNote", max_length=200)
    chapter_pacing_role: str = Field(default="regular", alias="chapterPacingRole")

    model_config = {"populate_by_name": True}


class WritingParamsUpdateRequest(BaseModel):
    target_words_per_chapter: int | None = Field(default=None, alias="targetWordsPerChapter", ge=500, le=15000)
    pov_mode: str | None = Field(default=None, alias="povMode")
    pov_character_name: str | None = Field(default=None, alias="povCharacterName", max_length=40)
    platform_pacing: str | None = Field(default=None, alias="platformPacing")
    golden_three_chapters_guard: bool | None = Field(default=None, alias="goldenThreeChaptersGuard")
    custom_style_note: str | None = Field(default=None, alias="customStyleNote", max_length=200)
    chapter_pacing_role: str | None = Field(default=None, alias="chapterPacingRole")
    chapter_tag: str | None = Field(default=None, alias="chapterTag")
    pacing_role: str | None = Field(default=None, alias="pacingRole")

    model_config = {"populate_by_name": True}


class ChapterWritingParamsUpdateRequest(WritingParamsUpdateRequest):
    clear_override: bool = Field(default=False, alias="clearOverride")


class WritingParamsResponse(BaseModel):
    book_params: dict[str, Any] = Field(alias="bookParams")
    chapter_override: dict[str, Any] | None = Field(default=None, alias="chapterOverride")
    effective_params: dict[str, Any] = Field(alias="effectiveParams")

    model_config = {"populate_by_name": True}


# ─── v1.3 主编级四维审稿单（M3-3） ─────────────────────────────────


class EditorReviewQuickMetrics(BaseModel):
    word_count: int = Field(default=0, alias="wordCount")
    target_words: int = Field(default=3000, alias="targetWords")
    target_progress_pct: float = Field(default=0.0, alias="targetProgressPct")
    de_ai_score: int = Field(default=100, alias="deAiScore")
    has_ending_hook_signal: bool = Field(default=False, alias="hasEndingHookSignal")

    model_config = {"populate_by_name": True}


class EditorReviewDimensionScore(BaseModel):
    score: int = Field(default=75, ge=0, le=100)
    label: str = ""
    weight: float = 0.25
    comment: str = ""
    has_critical_ooc: bool = Field(default=False, alias="hasCriticalOoc")
    fake_hook_penalized: bool = Field(default=False, alias="fakeHookPenalized")

    model_config = {"populate_by_name": True}


class EditorReviewAnnotation(BaseModel):
    id: str
    dimension: Literal["ooc", "pacing_payoff", "density_bloat", "ending_hook"]
    severity: Literal["critical", "warning", "tip"] = "warning"
    paragraph_index: int = Field(alias="paragraphIndex", ge=1)
    target_excerpt: str = Field(default="", alias="targetExcerpt")
    issue_title: str = Field(alias="issueTitle")
    diagnosis: str = ""
    actionable_advice: str = Field(default="", alias="actionableAdvice")

    model_config = {"populate_by_name": True}


class EditorReviewResponse(BaseModel):
    id: str
    project_id: str = Field(alias="projectId")
    chapter_id: str = Field(alias="chapterId")
    chapter_content_hash: str = Field(default="", alias="chapterContentHash")
    chapter_tag: str = Field(default="regular", alias="chapterTag")
    review_mode: Literal["full_llm", "quick_preview"] = Field(default="full_llm", alias="reviewMode")
    overall_score: int = Field(default=0, alias="overallScore", ge=0, le=100)
    dimensions: dict[str, EditorReviewDimensionScore] = Field(default_factory=dict)
    summary: str = ""
    annotations: list[EditorReviewAnnotation] = Field(default_factory=list)
    source: str = "llm"
    created_at: str = Field(default="", alias="createdAt")

    model_config = {"populate_by_name": True}


class EditorReviewRunRequest(BaseModel):
    chapter_tag: str | None = Field(default=None, alias="chapterTag")
    chapter_pacing_role: str | None = Field(default=None, alias="chapterPacingRole")
    pacing_role: str | None = Field(default=None, alias="pacingRole")

    model_config = {"populate_by_name": True}

    @property
    def resolved_chapter_tag(self) -> str | None:
        return self.chapter_tag or self.chapter_pacing_role or self.pacing_role


class EditorReviewGetResponse(BaseModel):
    review: EditorReviewResponse | None = None
    previous_overall_score: int | None = Field(default=None, alias="previousOverallScore")
    content_drifted: bool = Field(default=False, alias="contentDrifted")
    quick_metrics: EditorReviewQuickMetrics = Field(alias="quickMetrics")

    model_config = {"populate_by_name": True}


class EditorReviewRunResponse(BaseModel):
    review_mode: Literal["full_llm", "quick_preview"] = Field(alias="reviewMode")
    review: EditorReviewResponse | None = None
    previous_overall_score: int | None = Field(default=None, alias="previousOverallScore")
    quick_metrics: EditorReviewQuickMetrics = Field(alias="quickMetrics")
    hint: str = ""

    model_config = {"populate_by_name": True}


class PolishAnnotationRequest(BaseModel):
    review_id: str = Field(alias="reviewId")
    annotation_id: str = Field(alias="annotationId")
    polish_intensity: Literal["light", "medium", "deep"] = Field(default="medium", alias="polishIntensity")

    model_config = {"populate_by_name": True}


class PolishAnnotationResponse(BaseModel):
    revision: RevisionRecordResponse
    diff: RevisionDiffResponse

    model_config = {"populate_by_name": True}


# ─── v1.3 纯本地创作统计（M3-5） ─────────────────────────────────


class DailyWritingStatPoint(BaseModel):
    date: str
    net_words: int = Field(default=0, alias="netWords")
    words_added: int = Field(default=0, alias="wordsAdded")
    saves_count: int = Field(default=0, alias="savesCount")

    model_config = {"populate_by_name": True}


class TopMaterialCategoryStat(BaseModel):
    category: str
    count: int = 0

    model_config = {"populate_by_name": True}


class LocalStatsResponse(BaseModel):
    days: int = 7
    today_words: int = Field(default=0, alias="todayWords")
    yesterday_words: int = Field(default=0, alias="yesterdayWords")
    today_delta: int = Field(default=0, alias="todayDelta")
    period_total_words: int = Field(default=0, alias="periodTotalWords")
    daily_series: list[DailyWritingStatPoint] = Field(default_factory=list, alias="dailySeries")
    chapter_target_hit_rate: float = Field(default=0.0, alias="chapterTargetHitRate")
    de_ai_avg_before: float | None = Field(default=None, alias="deAiAvgBefore")
    de_ai_avg_after: float | None = Field(default=None, alias="deAiAvgAfter")
    de_ai_sample_count: int = Field(default=0, alias="deAiSampleCount")
    diff_total_count: int = Field(default=0, alias="diffTotalCount")
    diff_accept_rate: float = Field(default=0.0, alias="diffAcceptRate")
    diff_rollback_rate: float = Field(default=0.0, alias="diffRollbackRate")
    plagiarism_intercept_count: int = Field(default=0, alias="plagiarismInterceptCount")
    top_material_categories: list[TopMaterialCategoryStat] = Field(default_factory=list, alias="topMaterialCategories")
    style_usage_count: int = Field(default=0, alias="styleUsageCount")

    model_config = {"populate_by_name": True}


class LocalStatsClearResponse(BaseModel):
    status: str = "cleared"
