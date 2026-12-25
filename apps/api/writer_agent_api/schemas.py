from __future__ import annotations

from typing import Any, Literal

from pydantic import BaseModel, Field, field_validator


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

    model_config = {"populate_by_name": True}


class MaterialLibraryResponse(BaseModel):
    id: str
    name: str
    description: str = ""
    item_count: int = Field(alias="itemCount")
    type_counts: dict[str, int] = Field(default_factory=dict, alias="typeCounts")
    category_counts: dict[str, int] = Field(default_factory=dict, alias="categoryCounts")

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
    updated_at: str = Field(default="", alias="updatedAt")
    updated_label: str = Field(default="刚刚更新", alias="updatedLabel")

    model_config = {"populate_by_name": True}


class ChapterCreateRequest(BaseModel):
    title: str
    chapter_order: int | None = Field(default=None, alias="chapterOrder")
    content: str = ""
    status: Literal["draft", "reviewing", "revised", "locked"] = "draft"

    model_config = {"populate_by_name": True}


class ChapterResponse(BaseModel):
    id: str
    project_id: str = Field(alias="projectId")
    title: str
    chapter_order: int = Field(alias="chapterOrder")
    word_count: int = Field(alias="wordCount")
    status: Literal["draft", "reviewing", "revised", "locked"] = "draft"
    content: str = ""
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
    created_at: str = Field(alias="createdAt")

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
    interest: str = ""
    emotion: str = ""
    power: str = ""
    information: str = ""
    strength: int = 0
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
    current_resource: str = Field(default="", alias="currentResource")
    current_relationship_change: str = Field(default="", alias="currentRelationshipChange")
    current_public_image: str = Field(default="", alias="currentPublicImage")
    current_secret: str = Field(default="", alias="currentSecret")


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
