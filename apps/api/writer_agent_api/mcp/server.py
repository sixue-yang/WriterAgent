"""Novel Writing MCP Server (FastMCP / MCPServer v2).

Exposes WriterAgent's domain capabilities — project assets, characters,
relationships, volumes, chapter outlines, foreshadows, chapter drafts/revisions,
writing context assembly, memory extraction, material library search, health
audit, and 27 web-novel methodology guides — over standard MCP (streamable-http
inside FastAPI or standalone stdio/HTTP CLI).
"""

from __future__ import annotations

import argparse
import logging
import uuid
from collections.abc import Callable
from typing import Any

from mcp.server.mcpserver import MCPServer

from ..knowledge.context_blocks import build_context_blocks
from ..llm import LlmError
from ..llm.prompt_loader import SKILL_REFS_DIR, load_ref
from ..schemas import (
    MaterialSearchRequest,
    SourceExtractCommitItem,
    SourceExtractCommitRequest,
)
from ..services.creation_service import ChapterLockedError, run_coro_blocking
from ..services.diff_service import DiffService, compute_text_hash
from ..services.editor_review_service import EditorReviewService
from ..services.export_service import ExportError, ExportService
from ..services.feature_flags_service import FeatureFlagsService
from ..services.source_extract_service import SourceExtractService
from ..services.summary_service import compute_content_hash
from ..services.workspace_service import (
    _UNSET,
    FORESHADOW_LAYER_ALIASES,
    FORESHADOW_STATUS_ALIASES,
    STORY_ROLE_ALIASES,
    VALID_CHAPTER_STATUSES,
    VALID_FORESHADOW_LAYERS,
    VALID_FORESHADOW_STATUSES,
    VALID_STORY_ASSET_TYPES,
    VALID_STORY_ROLES,
    DomainError,
    normalize_enum_value,
    normalize_lore_category,
)

logger = logging.getLogger(__name__)


def _validate_enum(
    field: str,
    value: Any,
    allowed: frozenset[str],
    aliases: dict[str, str] | None = None,
) -> tuple[str | None, str | None]:
    """Validate and normalize an MCP tool enum parameter against RFC §3.2.5 allowlists."""
    try:
        return normalize_enum_value(field, value, allowed, aliases), None
    except ValueError as exc:
        logger.warning("security_guard_triggered guard=mcp_enum field=%s", field)
        return None, str(exc)

_MCP_INSTRUCTIONS = """WriterAgent 小说创作 MCP 服务（渐进式共创原则）：
1. 渐进落盘、留白优先：按当前讨论只写已确认的最小字段，禁止未获明确要求就一次性编满十几个心理/弧光字段。
2. 指南按需单份读取：需要方法论时最多调用 1 次 read_writing_guide(topic, max_chars=2500) 读当前最相关的一份，禁止全量拉取。
3. 长期抗压缩便签与世界词条/时间线：作者的文风偏好与雷区禁忌存为 upsert_story_spec(asset_type="note")；战力/道具/势力/铁律存为 upsert_lore_entry；关键历史/剧情节点存为 upsert_timeline_event。
4. 正文与记忆安全闭环：get_writing_brief -> 写正文 -> save_chapter_draft（原章 ≥500 字骤降 >40% 将自动转待审修订）-> sync_chapter_memory；局部精修优先调用 patch_chapter_segment(apply_mode="candidate")；locked 章节严禁直接覆写正文。
5. 受控导出：export_project 仅允许导出至本机受控导出目录，禁止任何路径穿越字符。"""


def _new_id(prefix: str) -> str:
    return f"{prefix}-{uuid.uuid4().hex[:10]}"


def _resolve_character_id(ws: Any, project_id: str, id_or_name: str) -> str:
    target = (id_or_name or "").strip()
    if not target:
        return ""
    chars = ws.list_characters(project_id)
    for c in chars:
        if c.get("id") == target:
            return str(c["id"])
    for c in chars:
        if str(c.get("name") or "").strip() == target:
            return str(c["id"])
    return target


def _resolve_guide_name(topic: str) -> str | None:
    if not SKILL_REFS_DIR.is_dir():
        return None
    files = sorted(p.name for p in SKILL_REFS_DIR.glob("*.md"))
    q = (topic or "").strip().lower()
    if not q:
        return None
    for name in files:
        if name.lower() == q or name[:-3].lower() == q:
            return name
    for name in files:
        if q in name.lower():
            return name
    return None


def build_mcp_server(
    workspace_fn: Callable[[], Any],
    material_fn: Callable[[], Any],
    knowledge_fn: Callable[[], Any],
    gate_fn: Callable[[], Any],
    style_fn: Callable[[], Any] | None = None,
    diff_fn: Callable[[], Any] | None = None,
    export_fn: Callable[[], Any] | None = None,
    runtime_dir_fn: Callable[[], Any] | None = None,
    editor_review_fn: Callable[[], Any] | None = None,
    source_extract_fn: Callable[[], Any] | None = None,
    feature_flags_fn: Callable[[], Any] | None = None,
    stats_fn: Callable[[], Any] | None = None,
) -> MCPServer:
    """Construct a configured MCPServer instance bound to domain singletons."""
    server = MCPServer(
        name="writer-agent-novel",
        title="WriterAgent Novel Studio MCP",
        description="Chinese web-novel workbench MCP server for assets, memory, materials, drafting, diff revision, editor review, writing params, and sandboxed export.",
        instructions=_MCP_INSTRUCTIONS,
    )

    def _get_runtime_root():
        if runtime_dir_fn is not None:
            return runtime_dir_fn()
        from ..deps import runtime_dir

        return runtime_dir()

    def _get_feature_flags() -> FeatureFlagsService:
        if feature_flags_fn is not None:
            return feature_flags_fn()
        return FeatureFlagsService(_get_runtime_root() / "feature_flags.json")

    def _get_diff() -> DiffService:
        if diff_fn is not None:
            return diff_fn()
        return DiffService(workspace_fn(), feature_flags=_get_feature_flags())

    def _get_export() -> ExportService:
        if export_fn is not None:
            return export_fn()
        return ExportService(workspace_fn(), runtime_root=_get_runtime_root())

    def _get_editor_review() -> EditorReviewService:
        if editor_review_fn is not None:
            return editor_review_fn()
        return EditorReviewService(
            workspace_fn(),
            feature_flags=_get_feature_flags(),
            stats_service=stats_fn() if stats_fn is not None else None,
        )

    def _get_source_extract() -> SourceExtractService:
        if source_extract_fn is not None:
            return source_extract_fn()
        if style_fn is not None:
            ss = style_fn()
        else:
            from ..services.style_service import StyleService

            ss = StyleService(_get_runtime_root() / "styles.db", workspace=workspace_fn(), feature_flags=_get_feature_flags())
        return SourceExtractService(
            ss,
            material_fn(),
            workspace=workspace_fn(),
            feature_flags=_get_feature_flags(),
            stats_service=stats_fn() if stats_fn is not None else None,
        )

    @server.tool()
    def list_projects() -> dict:
        """列出当前工作台中的所有小说项目（id、书名、题材、状态、一句话故事核）。"""
        ws = workspace_fn()
        projects = ws.list_projects()
        return {
            "projects": [
                {
                    "id": p.id,
                    "name": p.name,
                    "genre": p.genre,
                    "state": p.state,
                    "storyCore": p.story_core,
                }
                for p in projects
            ]
        }

    @server.tool()
    def create_project(
        name: str,
        genre: str = "",
        story_core: str = "",
        state: str = "筹备中",
    ) -> dict:
        """新建一部小说项目并返回项目元信息（id、书名、题材、状态、一句话故事核）。纯 MCP 模式下开新书首选。"""
        ws = workspace_fn()
        snap = ws.create_project(name=name, genre=genre, state=state, story_core=story_core)
        p = snap.project
        return {
            "ok": True,
            "project": {
                "id": p.id,
                "name": p.name,
                "genre": p.genre,
                "state": p.state,
                "storyCore": p.story_core,
            },
        }

    @server.tool()
    def get_project_overview(project_id: str) -> dict:
        """读取项目全局概览：元信息、当前打开章节/划词选区、关联素材库、资产数量统计与核心目录。"""
        ws = workspace_fn()
        project = ws.get_project(project_id)
        ctx = ws.get_context(project_id)
        assets = ws.list_story_assets(project_id)
        chars = ws.list_characters(project_id)
        rels = ws.list_relationships(project_id)
        vols = ws.list_volumes(project_id)
        chapters = ws.list_chapters(project_id, include_content=False)
        foreshadows = ws.list_foreshadows(project_id)
        timeline_events = ws.list_timeline_events(project_id)
        lore_entries = ws.list_lore_entries(project_id, limit=200)
        linked_libs = ws.get_project_library_ids(project_id)

        active_chapter = None
        if ctx.chapter_id:
            try:
                ch = ws.get_chapter(project_id, ctx.chapter_id)
                active_chapter = {
                    "id": ch.id,
                    "title": ch.title,
                    "chapterOrder": ch.chapter_order,
                    "status": ch.status,
                    "wordCount": ch.word_count,
                }
            except KeyError:
                active_chapter = None

        return {
            "project": {
                "id": project.id,
                "name": project.name,
                "genre": project.genre,
                "state": project.state,
                "storyCore": project.story_core,
            },
            "workspaceContext": {
                "activePanel": ctx.active_panel,
                "activeChapter": active_chapter,
                "selectedText": ctx.selected_text or "",
                "activeMaterialLibraryIds": ctx.active_material_library_ids,
                "linkedMaterialLibraryIds": linked_libs,
            },
            "counts": {
                "storyAssets": len(assets),
                "characters": len(chars),
                "relationships": len(rels),
                "volumes": len(vols),
                "chapters": len(chapters),
                "foreshadows": len(foreshadows),
                "timelineEvents": len(timeline_events),
                "loreEntries": len(lore_entries),
            },
            "storyAssets": [
                {"id": a.id, "type": a.type, "subtype": a.subtype, "title": a.title, "preview": (a.content or "")[:240]}
                for a in assets
            ],
            "characters": [
                {"id": c.get("id"), "name": c.get("name"), "storyRole": c.get("storyRole"), "primaryFunction": c.get("primaryFunction")}
                for c in chars
            ],
            "chapters": [
                {"id": ch.id, "title": ch.title, "chapterOrder": ch.chapter_order, "status": ch.status, "wordCount": ch.word_count}
                for ch in chapters
            ],
        }

    @server.tool()
    def update_project_meta(
        project_id: str,
        name: str | None = None,
        genre: str | None = None,
        story_core: str | None = None,
        state: str | None = None,
    ) -> dict:
        """更新小说项目的书名、题材（genre）、一句话故事核（story_core）或连载状态（state）。
        一旦作者在问答中敲定或改定书名，立即调用本工具传入 name=... 将当前项目名同步为定稿书名。"""
        ws = workspace_fn()
        updated = ws.update_project(project_id, name=name, genre=genre, state=state, story_core=story_core)
        return {
            "ok": True,
            "project": {
                "id": updated.id,
                "name": updated.name,
                "genre": updated.genre,
                "state": updated.state,
                "storyCore": updated.story_core,
            },
        }

    @server.tool()
    def upsert_story_spec(
        project_id: str,
        asset_type: str,
        title: str,
        content: str,
        subtype: str = "",
        structured_data: dict[str, Any] | None = None,
    ) -> dict:
        """写入或更新小说核心设定资产。
        asset_type 支持: story_core（故事核）、worldbuilding（世界观）、specify（结构化规格，subtype 可为 genre / story_core）、outline（总纲）、constitution（创作宪法）、note（创作便签，适合保存文风偏好/雷区禁忌/暂定否决方向以防长聊压缩遗忘）。
        """
        norm_type, err = _validate_enum("asset_type", asset_type, VALID_STORY_ASSET_TYPES)
        if err or norm_type is None:
            return {"ok": False, "error": err or "asset_type 取值非法"}
        asset_type = norm_type
        ws = workspace_fn()
        ws.ensure_project(project_id)
        if asset_type == "specify" or structured_data is not None:
            saved = ws.write_specification(
                project_id,
                asset_type,
                subtype=subtype,
                structured_data=structured_data or {},
                content=content,
                title=title,
            )
        else:
            existing = next(
                (a for a in ws.list_story_assets(project_id) if a.type == asset_type and a.title == title),
                None,
            )
            if existing is None and asset_type in ("story_core", "worldbuilding"):
                existing = next((a for a in ws.list_story_assets(project_id) if a.type == asset_type), None)
            if existing:
                saved = ws.update_story_asset(project_id, existing.id, title=title, content=content)
            else:
                saved = ws.create_story_asset(project_id, asset_type, title, content)
        if asset_type == "story_core" and (content or "").strip():
            ws.update_project(project_id, story_core=content.strip())
        return {
            "ok": True,
            "asset": {
                "id": saved.id,
                "type": saved.type,
                "subtype": saved.subtype,
                "title": saved.title,
                "content": saved.content,
            },
        }

    @server.tool()
    def list_project_assets(project_id: str, kind: str) -> dict:
        """按类别拉取项目资产详情。
        kind 可选: characters | relationships | volumes | chapters | foreshadows | story_assets。
        """
        ws = workspace_fn()
        k = (kind or "").strip().lower()
        if k == "characters":
            return {"kind": k, "items": ws.list_characters(project_id)}
        if k == "relationships":
            return {"kind": k, "items": ws.list_relationships(project_id)}
        if k == "volumes":
            return {"kind": k, "items": ws.list_volumes(project_id)}
        if k == "chapters":
            return {
                "kind": k,
                "items": [
                    {
                        "id": ch.id,
                        "title": ch.title,
                        "chapterOrder": ch.chapter_order,
                        "status": ch.status,
                        "wordCount": ch.word_count,
                        "volumeId": ch.volume_id,
                    }
                    for ch in ws.list_chapters(project_id, include_content=False)
                ],
            }
        if k == "foreshadows":
            return {"kind": k, "items": ws.list_foreshadows(project_id)}
        if k in ("timeline", "timeline_events"):
            return {"kind": "timeline", "items": ws.list_timeline_events(project_id)}
        if k in ("lore", "lore_entries"):
            return {"kind": "lore", "items": ws.list_lore_entries(project_id, limit=200)}
        if k == "story_assets":
            return {
                "kind": k,
                "items": [
                    {
                        "id": a.id,
                        "type": a.type,
                        "subtype": a.subtype,
                        "title": a.title,
                        "content": a.content,
                        "structuredData": a.structured_data,
                    }
                    for a in ws.list_story_assets(project_id)
                ],
            }
        return {"ok": False, "error": f"不支持的资产类别: {kind}，可选 characters/relationships/volumes/chapters/foreshadows/timeline/lore/story_assets"}

    @server.tool()
    def upsert_character(
        project_id: str,
        name: str,
        story_role: str = "supporting",
        character_id: str | None = None,
        faction: str = "",
        primary_function: str = "",
        secondary_function: str = "",
        entry_necessity: str = "",
        external_goal: str = "",
        internal_gap: str = "",
        fear_loss: str = "",
        false_belief: str = "",
        true_need: str = "",
        default_strategy: str = "",
        decision_bias: str = "",
        bottom_line: str = "",
        breakdown_trigger: str = "",
        pressure_default: str = "",
        arc_start: str = "",
        arc_vol1: str = "",
        arc_mid: str = "",
        arc_end: str = "",
        aliases: list[str] | None = None,
        world_rule_refs: list[str] | None = None,
    ) -> dict:
        """创建或更新角色卡（若同名角色已存在则自动更新，保证幂等）。
        支持渐进式补全：新建角色只需传 name、story_role、primary_function 及已确认的核心冲突（如 external_goal），其余十余项深层心理/弧光字段请留空，等剧情写到再补，切忌一次性编满。
        story_role 可选: protagonist（主角）/ antagonist（反派）/ deuteragonist（二号人物）/ supporting（重要配角）/ minor（次要角色）。
        """
        norm_role, err = _validate_enum("story_role", story_role, VALID_STORY_ROLES, STORY_ROLE_ALIASES)
        if err or norm_role is None:
            return {"ok": False, "error": err or "story_role 取值非法"}
        story_role = norm_role
        ws = workspace_fn()
        ws.ensure_project(project_id)
        cid = character_id
        if not cid:
            existing = next(
                (c for c in ws.list_characters(project_id) if str(c.get("name") or "").strip() == name.strip()),
                None,
            )
            cid = str(existing["id"]) if existing and existing.get("id") else _new_id("char")
        payload: dict[str, Any] = {
            "name": name.strip(),
            "story_role": story_role,
        }
        optional_fields = {
            "faction": faction,
            "primary_function": primary_function,
            "secondary_function": secondary_function,
            "entry_necessity": entry_necessity,
            "external_goal": external_goal,
            "internal_gap": internal_gap,
            "fear_loss": fear_loss,
            "false_belief": false_belief,
            "true_need": true_need,
            "default_strategy": default_strategy,
            "decision_bias": decision_bias,
            "bottom_line": bottom_line,
            "breakdown_trigger": breakdown_trigger,
            "pressure_default": pressure_default,
            "arc_start": arc_start,
            "arc_vol1": arc_vol1,
            "arc_mid": arc_mid,
            "arc_end": arc_end,
        }
        for key, val in optional_fields.items():
            if val:
                payload[key] = val
        if aliases is not None:
            payload["aliases"] = aliases
        if world_rule_refs is not None:
            payload["world_rule_refs"] = world_rule_refs
        saved = ws.upsert_character(project_id, cid, payload)
        return {"ok": True, "character": saved}

    @server.tool()
    def upsert_relationship(
        project_id: str,
        character_a: str,
        character_b: str,
        relation_type: str,
        rel_label: str = "",
        interest: str = "",
        emotion: str = "",
        power: str = "",
        information: str = "",
        strength: int = 3,
        status: str = "active",
        relationship_id: str | None = None,
    ) -> dict:
        """创建或更新两个角色之间的张力关系（支持直接传角色名或角色 ID）。
        只需传当前已确认的核心维度（如 relation_type 与 1-2 个维度），未定字段留空。relation_type 如: 宿敌/盟友/师徒/试探/利益绑定/伪装合作。
        """
        ws = workspace_fn()
        ws.ensure_project(project_id)
        id_a = _resolve_character_id(ws, project_id, character_a)
        id_b = _resolve_character_id(ws, project_id, character_b)
        rid = relationship_id
        if not rid:
            existing = next(
                (
                    r
                    for r in ws.list_relationships(project_id)
                    if {r.get("characterIdA"), r.get("characterIdB")} == {id_a, id_b}
                    and str(r.get("relType") or "") == str(relation_type or "")
                ),
                None,
            )
            rid = str(existing["id"]) if existing and existing.get("id") else _new_id("rel")
        payload: dict[str, Any] = {
            "character_id_a": id_a,
            "character_id_b": id_b,
            "rel_type": relation_type,
            "rel_label": rel_label or relation_type,
            "strength": max(1, min(5, int(strength))),
            "status": status,
        }
        for key, val in (
            ("interest", interest),
            ("emotion", emotion),
            ("power", power),
            ("information", information),
        ):
            if val:
                payload[key] = val
        try:
            saved = ws.upsert_relationship(project_id, rid, payload, validate_constraints=True)
        except DomainError as exc:
            return {"ok": False, "code": exc.code, "error": exc.detail, **exc.extra}
        return {"ok": True, "relationship": saved}

    @server.tool()
    def upsert_volume(
        project_id: str,
        title: str,
        volume_id: str | None = None,
        volume_order: int | None = None,
        volume_function: str = "",
        start_state: str = "",
        volume_goal: str = "",
        volume_obstacle: str = "",
        climax_payoff: str = "",
        volume_end_change: str = "",
        emotion_curve: list[str] | None = None,
    ) -> dict:
        """创建或更新卷纲（按 volume_id 或同标题匹配更新；仅传当前已确认字段，未定项留空）。"""
        ws = workspace_fn()
        ws.ensure_project(project_id)
        existing_vols = ws.list_volumes(project_id)
        vid = volume_id
        if not vid:
            matched = next(
                (v for v in existing_vols if str(v.get("title") or "").strip() == title.strip()),
                None,
            )
            vid = str(matched["id"]) if matched and matched.get("id") else _new_id("vol")
        if volume_order is None:
            matched = next((v for v in existing_vols if v.get("id") == vid), None)
            volume_order = int(matched.get("volumeOrder")) if matched and matched.get("volumeOrder") else len(existing_vols) + 1
        payload: dict[str, Any] = {"title": title.strip(), "volume_order": volume_order}
        for key, val in (
            ("volume_function", volume_function),
            ("start_state", start_state),
            ("volume_goal", volume_goal),
            ("volume_obstacle", volume_obstacle),
            ("climax_payoff", climax_payoff),
            ("volume_end_change", volume_end_change),
        ):
            if val:
                payload[key] = val
        if emotion_curve is not None:
            payload["emotion_curve"] = emotion_curve
        saved = ws.upsert_volume(project_id, vid, payload)
        return {"ok": True, "volume": saved}

    @server.tool()
    def upsert_chapter_outline(
        project_id: str,
        chapter_title: str = "",
        chapter_id: str | None = None,
        volume_id: str | None = None,
        chapter_order: int | None = None,
        chapter_function: str = "",
        protagonist_goal: str = "",
        external_obstacle: str = "",
        internal_obstacle: str = "",
        scene_sequence: list[str] | None = None,
        info_release: list[str] | None = None,
        payoff_beat: str = "",
        foreshadow_actions: list[str] | None = None,
        chapter_end_hook: str = "",
        state_change: str = "",
        participants: list[str] | None = None,
    ) -> dict:
        """创建或更新章纲（若目标章节尚不存在，会先自动建章再绑定章纲；仅传当前已确认字段，未定项留空）。"""
        ws = workspace_fn()
        ws.ensure_project(project_id)
        chapters = ws.list_chapters(project_id)
        target_ch = None
        if chapter_id:
            target_ch = next((c for c in chapters if c.id == chapter_id), None)
        if target_ch is None and chapter_title.strip():
            target_ch = next((c for c in chapters if c.title.strip() == chapter_title.strip()), None)
        if target_ch is None:
            target_ch = ws.create_chapter(
                project_id,
                title=chapter_title.strip() or f"第 {len(chapters) + 1} 章",
                chapter_order=chapter_order,
                content="",
                status="draft",
                volume_id=volume_id,
            )
        payload: dict[str, Any] = {"status": "ready"}
        for key, val in (
            ("chapter_function", chapter_function),
            ("protagonist_goal", protagonist_goal),
            ("external_obstacle", external_obstacle),
            ("internal_obstacle", internal_obstacle),
            ("payoff_beat", payoff_beat),
            ("chapter_end_hook", chapter_end_hook),
            ("state_change", state_change),
        ):
            if val:
                payload[key] = val
        if scene_sequence is not None:
            payload["scene_sequence"] = scene_sequence
        if info_release is not None:
            payload["info_release"] = info_release
        if foreshadow_actions is not None:
            payload["foreshadow_actions"] = foreshadow_actions
        if participants is not None:
            payload["participants"] = participants
        saved = ws.upsert_chapter_outline(project_id, target_ch.id, payload)
        return {"ok": True, "chapterId": target_ch.id, "chapterTitle": target_ch.title, "outline": saved}

    @server.tool()
    def upsert_foreshadow(
        project_id: str,
        title: str,
        foreshadow_id: str | None = None,
        layer: str = "mid",
        foreshadow_type: str = "",
        surface_trace: str = "",
        true_pointer: str = "",
        misdirection: str = "",
        bound_characters: list[str] | None = None,
        bound_world_rule: str = "",
        resolve_target_emotion: str = "",
        planted_chapter_id: str | None = None,
        target_resolve_chapter_id: str | None = None,
        advance_nodes: list[str] | None = None,
        status: str = "planted",
    ) -> dict:
        """创建或更新伏笔（仅传当前已确认字段，未定项留空；layer: short/mid/long；status: untriggered/planted/advancing/resolved/deferred/abandoned）。"""
        norm_layer, layer_err = _validate_enum("layer", layer, VALID_FORESHADOW_LAYERS, FORESHADOW_LAYER_ALIASES)
        if layer_err or norm_layer is None:
            return {"ok": False, "error": layer_err or "layer 取值非法"}
        norm_status, status_err = _validate_enum("status", status, VALID_FORESHADOW_STATUSES, FORESHADOW_STATUS_ALIASES)
        if status_err or norm_status is None:
            return {"ok": False, "error": status_err or "status 取值非法"}
        layer = norm_layer
        status = norm_status
        ws = workspace_fn()
        ws.ensure_project(project_id)
        existing = ws.list_foreshadows(project_id)
        fid = foreshadow_id
        if not fid:
            matched = next(
                (f for f in existing if str(f.get("title") or "").strip() == title.strip()),
                None,
            )
            fid = str(matched["id"]) if matched and matched.get("id") else _new_id("fore")
        payload: dict[str, Any] = {
            "title": title.strip(),
            "layer": layer,
            "status": status,
        }
        for key, val in (
            ("foreshadow_type", foreshadow_type),
            ("surface_trace", surface_trace),
            ("true_pointer", true_pointer),
            ("misdirection", misdirection),
            ("bound_world_rule", bound_world_rule),
            ("resolve_target_emotion", resolve_target_emotion),
            ("planted_chapter_id", planted_chapter_id),
            ("target_resolve_chapter_id", target_resolve_chapter_id),
        ):
            if val:
                payload[key] = val
        if bound_characters is not None:
            payload["bound_characters"] = bound_characters
        if advance_nodes is not None:
            payload["advance_nodes"] = advance_nodes
        saved = ws.upsert_foreshadow(project_id, fid, payload)
        return {"ok": True, "foreshadow": saved}

    @server.tool()
    def read_chapter(
        project_id: str,
        chapter_id: str,
        include_outline: bool = True,
        include_states: bool = True,
    ) -> dict:
        """读取指定章节的完整正文、章纲、章节摘要及该章角色状态。"""
        ws = workspace_fn()
        ch = ws.get_chapter(project_id, chapter_id)
        result: dict[str, Any] = {
            "chapter": {
                "id": ch.id,
                "title": ch.title,
                "chapterOrder": ch.chapter_order,
                "status": ch.status,
                "wordCount": ch.word_count,
                "volumeId": ch.volume_id,
                "content": ch.content,
            }
        }
        if include_outline:
            result["outline"] = ws.get_chapter_outline(chapter_id, project_id=project_id)
        result["summary"] = ws.get_chapter_summary(chapter_id, project_id=project_id)
        if include_states:
            result["characterStates"] = ws.list_character_states_for_chapter(chapter_id, project_id=project_id)
        return result

    @server.tool()
    def save_chapter_draft(
        project_id: str,
        title: str,
        content: str,
        chapter_id: str | None = None,
        volume_id: str | None = None,
        chapter_order: int | None = None,
        status: str = "draft",
        force_overwrite: bool = False,
    ) -> dict:
        """保存章节正文草稿（新建或更新）。
        - 若目标章节状态为 locked，会拒绝覆盖以保护定稿；
        - 若原章 ≥500 字且新稿字数骤降 >40% 且未传 force_overwrite=True，将自动转为待审修订稿并返回 WORD_COUNT_DROP_GUARD。
        """
        norm_status, err = _validate_enum("status", status, VALID_CHAPTER_STATUSES)
        if err or norm_status is None:
            return {"ok": False, "error": err or "status 取值非法"}
        status = norm_status
        ws = workspace_fn()
        ws.ensure_project(project_id)
        if chapter_id:
            try:
                existing = ws.get_chapter(project_id, chapter_id)
            except KeyError:
                existing = None
            if existing is not None:
                if existing.status == "locked":
                    logger.warning(
                        "chapter_lock_blocked source=mcp_tool action=ai_write project_id=%s chapter_id=%s",
                        project_id,
                        chapter_id,
                    )
                    return {
                        "ok": False,
                        "code": "CHAPTER_LOCKED",
                        "error": f"章节《{existing.title}》处于 locked 定稿状态，禁止直接覆盖。请提示作者解锁，或使用 save_chapter_revision(apply_to_chapter=False) 留存修订记录。",
                    }
                guarded, _rev, guard_payload = _get_diff().guard_chapter_overwrite(
                    project_id,
                    chapter_id,
                    content,
                    force_overwrite=force_overwrite,
                    reason=f"save_chapter_draft: {title or existing.title}",
                    source_engine="dsh",
                )
                if guarded:
                    return guard_payload
                try:
                    updated = ws.update_chapter(
                        project_id,
                        chapter_id,
                        content=content,
                        status=status,
                        title=title or existing.title,
                        chapter_order=chapter_order,
                        volume_id=volume_id if volume_id is not None else _UNSET,
                    )
                except ChapterLockedError as exc:
                    return {"ok": False, "code": exc.code, "error": f"章节处于 locked 定稿状态：{exc.detail}"}
                ws.update_context(project_id, chapterId=updated.id, activePanel="editor")
                return {
                    "ok": True,
                    "chapter": {
                        "id": updated.id,
                        "title": updated.title,
                        "chapterOrder": updated.chapter_order,
                        "status": updated.status,
                        "wordCount": updated.word_count,
                    },
                }
        created = ws.create_chapter(
            project_id,
            title=title.strip() or "未命名章节",
            chapter_order=chapter_order,
            content=content,
            status=status,
            volume_id=volume_id,
        )
        return {
            "ok": True,
            "chapter": {
                "id": created.id,
                "title": created.title,
                "chapterOrder": created.chapter_order,
                "status": created.status,
                "wordCount": created.word_count,
            },
        }

    @server.tool()
    def save_chapter_revision(
        project_id: str,
        chapter_id: str,
        revised_text: str,
        change_summary: list[str],
        apply_to_chapter: bool = True,
        used_material_ids: list[str] | None = None,
        risk_warnings: list[str] | None = None,
        goal: str = "正文去AI味与润色修订",
        force_overwrite: bool = False,
    ) -> dict:
        """保存章节修订记录（含改动说明与引用素材ID），并默认将修订稿写回章节正文。
        - 若 apply_to_chapter=True 且原章 ≥500 字、新稿字数骤降 >40% 且未传 force_overwrite=True，
          将自动转为待审候选修订稿并返回 WORD_COUNT_DROP_GUARD（不覆盖正文）；
        - 落库与写回正文在同一 SQLite atomic_write 事务内原子完成，并写入 base_content_hash / applied_content_hash 以支持冲突校验与回滚。
        """
        ws = workspace_fn()
        ch = ws.get_chapter(project_id, chapter_id)
        if apply_to_chapter and ch.status == "locked":
            logger.warning(
                "chapter_lock_blocked source=mcp_tool action=ai_write project_id=%s chapter_id=%s",
                project_id,
                chapter_id,
            )
            return {
                "ok": False,
                "code": "CHAPTER_LOCKED",
                "error": f"章节《{ch.title}》处于 locked 定稿状态，不能直接写回正文；可传 apply_to_chapter=False 仅记录修订稿。",
            }
        if apply_to_chapter:
            guarded, _guard_rev, guard_payload = _get_diff().guard_chapter_overwrite(
                project_id,
                chapter_id,
                revised_text,
                force_overwrite=force_overwrite,
                reason=goal or "save_chapter_revision",
                source_engine="dsh",
            )
            if guarded:
                return guard_payload

        orig_content = ch.content or ""
        base_hash = compute_text_hash(orig_content)
        applied_hash = compute_text_hash(revised_text) if apply_to_chapter else ""
        ctx = ws.get_context(project_id)
        run = ws.create_run(
            project_id,
            chapter_id,
            "mcp_revision",
            goal,
            ctx,
            {"chapterId": chapter_id, "applyToChapter": apply_to_chapter, "forceOverwrite": force_overwrite},
        )
        try:
            with ws.atomic_write():
                rev = ws.save_revision(
                    run.id,
                    project_id,
                    chapter_id,
                    orig_content,
                    revised_text,
                    change_summary or ["优化结构与语言质感"],
                    used_material_ids or [],
                    risk_warnings or [],
                    {"goal": goal},
                    {"usedMaterialIds": used_material_ids or []},
                    status="applied" if apply_to_chapter else "pending",
                    scope="chapter",
                    before_snapshot=orig_content,
                    base_content_hash=base_hash,
                    applied_content_hash=applied_hash,
                    source_engine="dsh",
                )
                if apply_to_chapter:
                    ws.update_chapter(project_id, chapter_id, content=revised_text, status="revised")
            ws.complete_run(run.id, {"revisionId": rev.id}, f"已生成修订记录（{len(change_summary)} 项改动）")
            return {
                "ok": True,
                "revisionId": rev.id,
                "chapterId": chapter_id,
                "appliedToChapter": apply_to_chapter,
                "wordCount": len(revised_text),
            }
        except ChapterLockedError as exc:
            ws.fail_run(run.id, exc.detail)
            return {"ok": False, "code": exc.code, "error": f"章节处于 locked 定稿状态：{exc.detail}"}
        except Exception as exc:
            logger.warning(
                "save_chapter_revision failed project_id=%s chapter_id=%s run_id=%s",
                project_id,
                chapter_id,
                run.id,
                exc_info=True,
            )
            ws.fail_run(run.id, str(exc))
            return {"ok": False, "error": str(exc)}

    @server.tool()
    def get_writing_brief(
        project_id: str,
        chapter_id: str | None = None,
        goal: str = "",
        token_budget: int = 6000,
    ) -> dict:
        """写前上下文 V2 一键装配（默认 6000 tokens）：禁忌便签必保、核心铁律+双路词条召回、动态角色与前 N-1 章跨章回溯状态、防未来剧透摘要、前章 600-800 字尾段（含跨卷转场）、逾期伏笔置顶与近期时间线。"""
        ws = workspace_fn()
        ss = style_fn() if style_fn is not None else None
        assembly = build_context_blocks(
            project_id,
            ws,
            chapter_id=chapter_id,
            current_phase="body",
            token_budget=token_budget,
            style_service=ss,
            scene_query=goal,
        )
        if assembly.text:
            return {
                "tokenEstimate": assembly.token_estimate,
                "droppedBlocks": assembly.dropped,
                "blocks": [{"id": b.id, "group": b.group, "text": b.text} for b in assembly.blocks],
                "brief": assembly.text,
            }
        # 兜底走 KnowledgeStore（禁止裸调 asyncio.run）
        from ..knowledge import ChapterIntent

        ks = knowledge_fn()
        wctx = run_coro_blocking(ks.assemble_context(project_id, ChapterIntent(chapter_id=chapter_id, goal=goal)))
        return {
            "tokenEstimate": wctx.token_estimate,
            "droppedBlocks": [],
            "blocks": [{"id": k, "group": k, "text": v} for k, v in wctx.sections.items()],
            "brief": wctx.text,
        }

    @server.tool()
    def sync_chapter_memory(
        project_id: str,
        chapter_id: str,
        summary: str,
        key_events: list[str] | None = None,
        characters_present: list[str] | None = None,
        foreshadow_events: list[dict[str, str]] | None = None,
        character_state_changes: list[dict[str, str]] | None = None,
    ) -> dict:
        """写后记忆落库：保存本章摘要、关键事件、伏笔动作（action=planted|resolved, description）与角色状态变化（name/currentGoal/resource/relationshipChange/publicImage/secret）。"""
        ws = workspace_fn()
        ch = ws.get_chapter(project_id, chapter_id)
        ws.save_chapter_summary(
            chapter_id=chapter_id,
            project_id=project_id,
            summary=summary,
            key_events=key_events or [],
            characters_present=characters_present or [],
            foreshadowing_progress=foreshadow_events or [],
            source_text_length=len(ch.content or ""),
            source="dsh",
            content_hash=compute_content_hash(ch.content or ""),
        )
        normalized_events = [
            {
                "chapter_order": ch.chapter_order,
                "action": ev.get("action"),
                "description": ev.get("description"),
                "foreshadow_id": ev.get("foreshadowId") or ev.get("foreshadow_id"),
            }
            for ev in (foreshadow_events or [])
            if isinstance(ev, dict)
        ]
        ws.replace_foreshadowing_events(chapter_id, project_id, normalized_events, sync_to_ledger=True)

        state_count = 0
        if character_state_changes:
            chars = ws.list_characters(project_id)
            for item in character_state_changes:
                if not isinstance(item, dict):
                    continue
                name = str(item.get("name") or "").strip()
                cid = item.get("characterId") or _resolve_character_id(ws, project_id, name)
                matched = next((c for c in chars if c.get("id") == cid or c.get("name") == name), None)
                if not matched:
                    continue
                payload: dict[str, Any] = {
                    "character_id": matched["id"],
                    "chapter_id": chapter_id,
                }
                mapping = {
                    "currentIdentity": "current_identity",
                    "currentGoal": "current_goal",
                    "location": "current_location",
                    "currentLocation": "current_location",
                    "status": "current_status",
                    "currentStatus": "current_status",
                    "resource": "current_resource",
                    "currentResource": "current_resource",
                    "currentResources": "current_resource",
                    "relationshipChange": "current_relationship_change",
                    "currentRelationshipChange": "current_relationship_change",
                    "publicImage": "current_public_image",
                    "currentPublicImage": "current_public_image",
                    "secret": "current_secret",
                    "currentSecret": "current_secret",
                }
                for src, dst in mapping.items():
                    if item.get(src) is not None and str(item.get(src)).strip() != "":
                        payload[dst] = str(item[src])
                if "isFlashback" in item and item["isFlashback"] is not None:
                    payload["is_flashback"] = bool(item["isFlashback"])
                elif "is_flashback" in item and item["is_flashback"] is not None:
                    payload["is_flashback"] = bool(item["is_flashback"])
                if len(payload) > 2:
                    ws.upsert_character_state(project_id, _new_id("cstate"), payload)
                    state_count += 1
        return {
            "ok": True,
            "chapterId": chapter_id,
            "foreshadowEventsCount": len(normalized_events),
            "characterStatesUpdated": state_count,
        }

    @server.tool()
    def search_materials(
        project_id: str,
        query: str = "",
        problems: list[str] | None = None,
        need_categories: list[str] | None = None,
        limit: int = 8,
    ) -> dict:
        """检索网文素材库（动作/心理/环境/对话/高潮描写等），用于润色与去 AI 味。
        problems 可选标签如: AI味重、情绪直白、动作单薄、对话干、节奏平、场景空、爽点不足。
        """
        ws = workspace_fn()
        ms = material_fn()
        ctx = ws.get_context(project_id)
        lib_ids = list(ctx.active_material_library_ids or [])
        if not lib_ids:
            lib_ids = ws.get_project_library_ids(project_id)
        if not lib_ids:
            lib_ids = [lib.id for lib in ms.list_libraries()]
        res = ms.search(
            MaterialSearchRequest(
                libraryIds=lib_ids,
                problems=problems or [],
                needCategories=need_categories or [],
                query=query,
                limit=max(1, min(20, int(limit))),
            )
        )
        return res.model_dump(by_alias=True)

    @server.tool()
    def audit_project_health(project_id: str) -> dict:
        """非阻塞顾问式体检：检查当前设定完整度、未回收伏笔与章节字数分布，给出参考建议（绝不阻止创作）。"""
        ws = workspace_fn()
        gate = gate_fn()
        status = gate.to_phase_status(project_id)
        unresolved = ws.list_unresolved_foreshadowing(project_id)
        chapters = ws.list_chapters(project_id)
        return {
            "completionPercent": status.completion,
            "suggestedFocus": status.current_phase,
            "phases": [
                {
                    "key": p.key,
                    "label": p.label,
                    "status": p.status,
                    "missing": p.missing,
                }
                for p in status.phases
            ],
            "unresolvedForeshadowEvents": unresolved[:20],
            "chapterWordCounts": [
                {"title": ch.title, "status": ch.status, "wordCount": ch.word_count}
                for ch in chapters
            ],
        }

    @server.tool()
    def read_writing_guide(topic: str = "", max_chars: int = 0) -> dict:
        """按需列出或读取内置网文创作指南（建议每次只读当前阶段最相关的 1 份，避免一次拉取多份消耗 Token）。
        topic 为空时返回全部可用指南目录；传入 max_chars>0 时按字符预算截断以节省上下文。"""
        files = sorted(p.name for p in SKILL_REFS_DIR.glob("*.md")) if SKILL_REFS_DIR.is_dir() else []
        if not (topic or "").strip():
            return {
                "availableGuides": [f[:-3] for f in files],
                "hint": "传入 topic（如 opening-three-chapters、draft-execution、revision-deslop）即可按需读取单份指南。",
            }
        matched = _resolve_guide_name(topic)
        if not matched:
            return {
                "ok": False,
                "error": f"未找到匹配指南: {topic}",
                "availableGuides": [f[:-3] for f in files],
            }
        content = load_ref(matched)
        truncated = False
        if max_chars > 0 and len(content) > max_chars:
            content = content[:max_chars].rstrip() + "\n…（已按 max_chars 预算截断）"
            truncated = True
        return {
            "ok": True,
            "guide": matched[:-3],
            "truncated": truncated,
            "content": content,
        }

    @server.tool()
    def extract_style_profile(
        project_id: str,
        name: str,
        sample_text: str,
        source_work: str = "",
        bind_to_project: bool = True,
    ) -> dict:
        """从目标作品样章提取双层「风格包」（客观统计指纹 + 声音宪法 + FTS5 微场景范例），并默认绑定到当前小说。"""
        if style_fn is None:
            return {"ok": False, "error": "风格引擎未挂载"}
        try:
            profile = style_fn().extract_profile(
                name=name,
                sample_text=sample_text,
                source_work=source_work,
                project_id=project_id,
                bind_to_project=bind_to_project,
                use_llm=True,
            )
            return {
                "ok": True,
                "profile": {
                    "id": profile["id"],
                    "name": profile["name"],
                    "exemplarCount": profile["exemplarCount"],
                    "fingerprint": profile["fingerprint"],
                    "voiceConstitution": profile["voiceConstitution"],
                },
            }
        except ValueError as exc:
            return {"ok": False, "error": str(exc)}

    @server.tool()
    def get_style_guide(
        project_id: str,
        scene_query: str = "",
        scene_type: str = "",
        limit: int = 2,
    ) -> dict:
        """读取本书已绑定的「风格锚点」与同场景微范例（严格防照抄，仅继承断句节奏、视角距离与留白方式）。"""
        if style_fn is None:
            return {"ok": False, "error": "风格引擎未挂载"}
        block = style_fn().build_style_injection_block(
            project_id,
            scene_query=scene_query,
            scene_type=scene_type,
            limit=max(1, min(int(limit), 4)),
        )
        if not block:
            return {"ok": True, "bound": False, "hint": "当前小说尚未绑定风格包，可在「素材 → 风格包」提取并绑定。"}
        return {"ok": True, "bound": True, **block}

    @server.tool()
    def scan_text_deai(
        project_id: str,
        text: str = "",
        chapter_id: str = "",
    ) -> dict:
        """0-Token 确定性体检：扫描 AI 高频套话、结尾升华、与目标风格包的节奏偏差、及 10 字连续重叠防抄袭检测，精准定位最需微创重写的段落。"""
        if style_fn is None:
            return {"ok": False, "error": "风格引擎未挂载"}
        target_text = (text or "").strip()
        if not target_text and chapter_id:
            ch = workspace_fn().get_chapter(project_id, chapter_id)
            target_text = ch.content or ""
        if not target_text:
            return {"ok": False, "error": "请传入 text 或有效的 chapter_id"}
        return {"ok": True, **style_fn().scan_text(target_text, project_id=project_id)}

    # ── v1.2 New MCP Tools (RFC §3.3 / PMO #4 / AUD-06) ──────────

    @server.tool()
    def upsert_timeline_event(
        project_id: str,
        title: str,
        story_time: str = "",
        chapter_id: str | None = None,
        chapter_order: int | None = None,
        description: str = "",
        participants: list[str] | None = None,
        impact: str = "",
        event_id: str | None = None,
    ) -> dict:
        """创建或更新故事时间线事件（用于记录背景史或关键剧情节点，写前按章序防剧透装配）。"""
        ws = workspace_fn()
        eid = event_id or _new_id("tl")
        payload: dict[str, Any] = {
            "title": title,
            "story_time": story_time,
            "description": description,
            "impact": impact,
        }
        if chapter_id is not None:
            payload["chapter_id"] = chapter_id
        if chapter_order is not None:
            payload["chapter_order"] = chapter_order
        if participants is not None:
            payload["participants"] = participants
        try:
            saved = ws.upsert_timeline_event(project_id, eid, payload)
        except DomainError as exc:
            return {"ok": False, "code": exc.code, "error": exc.detail, **exc.extra}
        except KeyError:
            return {"ok": False, "code": "RESOURCE_NOT_FOUND", "error": "目标项目、章节或时间线事件不存在。"}
        except ValueError as exc:
            return {"ok": False, "code": "VALIDATION_ERROR", "error": str(exc)}
        return {"ok": True, "timelineEvent": saved}

    @server.tool()
    def list_timeline_events(
        project_id: str,
        chapter_order_max: int | None = None,
    ) -> dict:
        """查询项目故事时间线事件列表（可传 chapter_order_max 按当前章序防剧透截断）。"""
        ws = workspace_fn()
        try:
            items = ws.list_timeline_events(project_id, chapter_order_max=chapter_order_max)
        except KeyError:
            return {"ok": False, "code": "RESOURCE_NOT_FOUND", "error": "项目不存在。"}
        return {"ok": True, "items": items}

    @server.tool()
    def upsert_lore_entry(
        project_id: str,
        name: str,
        category: str = "other",
        summary: str = "",
        detail: str = "",
        is_core_rule: bool = False,
        aliases: list[str] | None = None,
        tags: list[str] | None = None,
        entry_id: str | None = None,
    ) -> dict:
        """创建或更新世界词条（战力境界 power_system / 道具宝物 item / 势力宗门 faction / 地理场景 location / 世界铁律 rule / 其他 other；支持中文同义词归一化）。"""
        try:
            norm_cat = normalize_lore_category(category)
        except DomainError as exc:
            logger.warning("security_guard_triggered guard=mcp_enum field=category")
            return {"ok": False, "code": exc.code, "error": exc.detail}
        ws = workspace_fn()
        try:
            ws.ensure_project(project_id)
        except KeyError:
            return {"ok": False, "code": "RESOURCE_NOT_FOUND", "error": "项目不存在。"}

        eid = entry_id
        if not eid:
            existing = next(
                (e for e in ws.list_lore_entries(project_id, limit=500) if str(e.get("name") or "").strip() == name.strip()),
                None,
            )
            eid = str(existing["id"]) if existing and existing.get("id") else _new_id("lore")

        payload: dict[str, Any] = {
            "category": norm_cat,
            "name": name,
            "summary": summary,
            "detail": detail,
            "is_core_rule": bool(is_core_rule),
        }
        if aliases is not None:
            payload["aliases"] = aliases
        if tags is not None:
            payload["tags"] = tags
        try:
            saved = ws.upsert_lore_entry(project_id, eid, payload)
        except DomainError as exc:
            return {"ok": False, "code": exc.code, "error": exc.detail, **exc.extra}
        except KeyError:
            return {"ok": False, "code": "RESOURCE_NOT_FOUND", "error": "词条不存在或无权访问。"}
        except ValueError as exc:
            return {"ok": False, "code": "VALIDATION_ERROR", "error": str(exc)}
        return {"ok": True, "loreEntry": saved}

    @server.tool()
    def search_lore_entries(
        project_id: str,
        query: str = "",
        category: str = "",
        core_only: bool = False,
        limit: int = 10,
    ) -> dict:
        """双路检索世界词条百科（名称/别名子串直击优先 + FTS5 trigram 全文兜底，完美命中 2 字短词如「金丹」「灵石」）。"""
        ws = workspace_fn()
        try:
            items = ws.search_lore_entries(
                project_id,
                query=query,
                category=category,
                core_only=core_only,
                limit=max(1, min(50, int(limit))),
            )
        except DomainError as exc:
            return {"ok": False, "code": exc.code, "error": exc.detail}
        except KeyError:
            return {"ok": False, "code": "RESOURCE_NOT_FOUND", "error": "项目不存在。"}
        return {"ok": True, "items": items}

    @server.tool()
    def get_effective_character_states(
        project_id: str,
        target_chapter_order: int | None = None,
        character_ids: list[str] | None = None,
    ) -> dict:
        """回溯前 N-1 章各角色实时有效状态快照（隔离闪回章、标出已死亡/退场角色）。"""
        ws = workspace_fn()
        try:
            states = ws.get_effective_character_states_before(
                project_id,
                target_chapter_order=target_chapter_order,
                character_ids=character_ids,
            )
        except KeyError:
            return {"ok": False, "code": "RESOURCE_NOT_FOUND", "error": "项目不存在。"}
        return {"ok": True, "states": states}

    @server.tool()
    def patch_chapter_segment(
        project_id: str,
        chapter_id: str,
        mode: str = "paragraph_index",
        replacement_text: str = "",
        paragraph_index: int | None = None,
        anchor_text: str = "",
        context_before: str = "",
        context_after: str = "",
        patches: list[dict[str, Any]] | None = None,
        reason: str = "",
        apply_mode: str = "candidate",
    ) -> dict:
        """段落级精准修改（支持单段或单快照多段 patches，1-based 非空自然段号）。
        - 短对话（<4 字如“好。”“嗯。”）在携带有效 paragraph_index 时免受最小长度限制；
        - 默认 apply_mode='candidate' 产出待审红绿 Diff 候选修订稿；locked 章节严禁 direct 写回。
        """
        if mode not in ("paragraph_index", "anchor_text"):
            return {"ok": False, "code": "VALIDATION_ERROR", "error": "mode 仅支持 paragraph_index 或 anchor_text。"}
        if apply_mode not in ("candidate", "direct"):
            return {"ok": False, "code": "VALIDATION_ERROR", "error": "apply_mode 仅支持 candidate 或 direct。"}
        try:
            res = _get_diff().patch_chapter_segment(
                project_id,
                chapter_id,
                mode=mode,
                paragraph_index=paragraph_index,
                anchor_text=anchor_text or None,
                context_before=context_before or None,
                context_after=context_after or None,
                replacement_text=replacement_text,
                patches=patches,
                reason=reason,
                apply_mode=apply_mode,
                source_engine="dsh",
            )
            return res.model_dump(by_alias=True)
        except ChapterLockedError as exc:
            return {"ok": False, "code": exc.code, "error": exc.detail}
        except DomainError as exc:
            return {"ok": False, "code": exc.code, "error": exc.detail, **exc.extra}
        except KeyError:
            return {"ok": False, "code": "RESOURCE_NOT_FOUND", "error": "目标项目或章节不存在。"}
        except ValueError as exc:
            return {"ok": False, "code": "VALIDATION_ERROR", "error": str(exc)}

    @server.tool()
    def export_project(
        project_id: str,
        scope: str = "book",
        format: str = "txt",
        output_filename: str = "",
        include_volumes: bool = True,
        skip_empty: bool = False,
        chapter_id: str | None = None,
        sections: list[str] | None = None,
    ) -> dict:
        """安全沙箱导出：支持导出整书（book: txt/md/docx）、单章（chapter: txt/md/docx）或设定集备份（bible: md/json）。
        输出文件严格限定于 <runtime_root>/exports/<safe_project_id>/，拒绝任何路径穿越字符（EXPORT_PATH_FORBIDDEN）。
        """
        try:
            return _get_export().export_to_sandbox(
                project_id,
                scope=scope,
                fmt=format,
                output_filename=output_filename,
                include_volumes=include_volumes,
                skip_empty=skip_empty,
                chapter_id=chapter_id,
                sections=sections,
                runtime_root=_get_runtime_root(),
            )
        except ExportError as exc:
            return {"ok": False, "code": exc.code, "error": exc.detail, **exc.extra}
        except KeyError:
            return {"ok": False, "code": "RESOURCE_NOT_FOUND", "error": "目标项目或章节不存在。"}

    # ── v1.3 New MCP Tools (RFC §3.3 · total 33 tools) ───────────

    @server.tool()
    def get_writing_params(project_id: str, chapter_id: str = "") -> dict:
        """读取小说项目的书级默认与章级覆写合成后的网文创作参数（目标字数、叙事视角、平台节奏、黄金三章、章节定位）。"""
        ws = workspace_fn()
        try:
            res = ws.get_writing_params(project_id, chapter_id or None)
        except DomainError as exc:
            return {"ok": False, "code": exc.code, "error": exc.detail, **exc.extra}
        except KeyError:
            return {"ok": False, "code": "RESOURCE_NOT_FOUND", "error": "目标项目或章节不存在。"}
        return {"ok": True, **res}

    @server.tool()
    def update_writing_params(
        project_id: str,
        chapter_id: str = "",
        target_words_per_chapter: int | None = None,
        pov_mode: str | None = None,
        pov_character_name: str | None = None,
        platform_pacing: str | None = None,
        golden_three_chapters_guard: bool | None = None,
        custom_style_note: str | None = None,
        chapter_pacing_role: str | None = None,
    ) -> dict:
        """更新书级默认或指定章节的网文创作参数（严格校验枚举与数值范围，非法返回 WRITING_PARAMS_INVALID / VALIDATION_ERROR）。"""
        payload: dict[str, Any] = {}
        if target_words_per_chapter is not None:
            payload["targetWordsPerChapter"] = target_words_per_chapter
        if pov_mode is not None:
            payload["povMode"] = pov_mode
        if pov_character_name is not None:
            payload["povCharacterName"] = pov_character_name
        if platform_pacing is not None:
            payload["platformPacing"] = platform_pacing
        if golden_three_chapters_guard is not None:
            payload["goldenThreeChaptersGuard"] = golden_three_chapters_guard
        if custom_style_note is not None:
            payload["customStyleNote"] = custom_style_note
        if chapter_pacing_role is not None:
            payload["chapterPacingRole"] = chapter_pacing_role

        ws = workspace_fn()
        try:
            if chapter_id:
                res = ws.update_chapter_writing_params(project_id, chapter_id, payload)
            else:
                res = ws.update_book_writing_params(project_id, payload)
                res.setdefault("chapterOverride", None)
        except DomainError as exc:
            return {"ok": False, "code": exc.code, "error": exc.detail, **exc.extra}
        except KeyError:
            return {"ok": False, "code": "RESOURCE_NOT_FOUND", "error": "目标项目或章节不存在。"}
        return {"ok": True, **res}

    @server.tool()
    def review_chapter_as_editor(
        project_id: str,
        chapter_id: str,
        pacing_role: str = "regular",
    ) -> dict:
        """执行主编级四维审稿（角色 OOC / 爽点节奏 / 信息密度 / 末 300 字追读钩子）。
        严格遵守 editorReviewEnabled 开关、100/300 三段字数门槛与 LLM_NOT_CONFIGURED 约束。
        """
        try:
            res = _get_editor_review().run_review(
                project_id,
                chapter_id,
                chapter_tag=pacing_role or None,
            )
            return {"ok": True, **res.model_dump(by_alias=True)}
        except LlmError as exc:
            return {"ok": False, "code": exc.code, "error": exc.detail}
        except DomainError as exc:
            return {"ok": False, "code": exc.code, "error": exc.detail, **exc.extra}
        except KeyError:
            return {"ok": False, "code": "RESOURCE_NOT_FOUND", "error": "目标项目或章节不存在。"}

    @server.tool()
    def extract_materials_from_text(
        project_id: str,
        sample_text: str,
        name: str = "",
        mode: str = "rule",
        extract_style: bool = True,
        extract_materials: bool = True,
    ) -> dict:
        """从标杆样章一键双提炼作品风格包与 6 类结构化文笔素材并自动绑定至当前书稿。
        受 ≥150 字、≤80 条、分类白名单与 llmDeepExtraction 功能开关保护。
        """
        ws = workspace_fn()
        try:
            if project_id:
                ws.ensure_project(project_id)
            svc = _get_source_extract()
            preview = svc.preview(
                text_content=sample_text,
                mode=mode,
                extract_style=extract_style,
                extract_materials=extract_materials,
                name=name or None,
                source_work=name or None,
                project_id=project_id or None,
            )
            commit_items = [
                SourceExtractCommitItem(
                    tempId=it.temp_id,
                    selected=it.selected,
                    category=it.category,
                    text=it.text,
                    usage=it.usage,
                    painPoints=list(it.pain_points or []),
                    avoidAiWords=it.avoid_ai_words,
                )
                for it in preview.material_items
            ]
            commit_res = svc.commit(
                SourceExtractCommitRequest(
                    previewId=preview.preview_id,
                    projectId=project_id or None,
                    autoBindToProject=bool(project_id),
                    extractStyle=extract_style,
                    styleName=name or None,
                    extractMaterials=extract_materials,
                    libraryName=(f"{name}素材集" if name else None),
                    items=commit_items,
                )
            )
            return {
                "ok": True,
                "mode": preview.mode,
                "charCount": preview.char_count,
                "extractedCount": sum(1 for it in preview.material_items if it.selected),
                "noiseCount": preview.noise_count,
                "categoryCounts": preview.category_counts,
                **commit_res.model_dump(by_alias=True),
            }
        except LlmError as exc:
            return {"ok": False, "code": exc.code, "error": exc.detail}
        except DomainError as exc:
            return {"ok": False, "code": exc.code, "error": exc.detail, **exc.extra}
        except KeyError:
            return {"ok": False, "code": "RESOURCE_NOT_FOUND", "error": "目标项目不存在。"}

    # ── MCP Resources ────────────────────────────────────

    @server.resource("novel://projects")
    def res_projects() -> str:
        import json

        return json.dumps(list_projects(), ensure_ascii=False, indent=2)

    @server.resource("novel://projects/{project_id}/overview")
    def res_project_overview(project_id: str) -> str:
        import json

        return json.dumps(get_project_overview(project_id), ensure_ascii=False, indent=2)

    @server.resource("novel://projects/{project_id}/chapters/{chapter_id}")
    def res_chapter(project_id: str, chapter_id: str) -> str:
        import json

        return json.dumps(read_chapter(project_id, chapter_id), ensure_ascii=False, indent=2)

    @server.resource("novel://projects/{project_id}/lore")
    def res_project_lore(project_id: str) -> str:
        import json

        return json.dumps(search_lore_entries(project_id, limit=50), ensure_ascii=False, indent=2)

    @server.resource("novel://projects/{project_id}/timeline")
    def res_project_timeline(project_id: str) -> str:
        import json

        return json.dumps(list_timeline_events(project_id), ensure_ascii=False, indent=2)

    @server.resource("novel://guides/{guide_name}")
    def res_guide(guide_name: str) -> str:
        matched = _resolve_guide_name(guide_name)
        return load_ref(matched) if matched else f"Guide not found: {guide_name}"

    # ── MCP Prompts ──────────────────────────────────────

    @server.prompt(name="start_novel", description="引导立项、题材定位、故事核与核心角色搭建")
    def prompt_start_novel(project_id: str = "demo-project", idea: str = "") -> str:
        return (
            f"请调用 get_project_overview('{project_id}') 了解项目现状，结合作者灵感「{idea or '待定'}」，"
            "和作者共创并落地故事核（update_project_meta / upsert_story_spec）、核心角色（upsert_character）与人物关系（upsert_relationship）。"
        )

    @server.prompt(name="plan_volume_and_chapters", description="规划卷纲、黄金三章细纲与伏笔")
    def prompt_plan_outline(project_id: str = "demo-project") -> str:
        return (
            f"请先调用 get_project_overview('{project_id}') 和 read_writing_guide('opening-three-chapters')，"
            "随后为项目规划卷纲（upsert_volume）、前三章细纲（upsert_chapter_outline）与初期伏笔（upsert_foreshadow）。"
        )

    @server.prompt(name="write_chapter", description="按写前装配 + 写后记忆回写闭环撰写章节正文")
    def prompt_write_chapter(project_id: str = "demo-project", chapter_id: str = "") -> str:
        return (
            f"请先调用 get_writing_brief(project_id='{project_id}', chapter_id='{chapter_id}') 与 read_writing_guide('draft-execution')，"
            "写出高张力正文后调用 save_chapter_draft 保存，并立即调用 sync_chapter_memory 记录摘要、伏笔与角色状态变化。"
        )

    @server.prompt(name="polish_and_deslop", description="检索素材库对指定章节做结构与语言去 AI 味精修")
    def prompt_deslop(project_id: str = "demo-project", chapter_id: str = "") -> str:
        return (
            f"请先调用 read_chapter('{project_id}', '{chapter_id}') 与 read_writing_guide('revision-deslop')，"
            "再调用 search_materials 检索动作/神态/心理素材，完成先结构后语言的润色后用 save_chapter_revision 保存。"
        )

    return server


def main() -> None:
    """Standalone CLI entrypoint for external DeepSeek Harness / Claude Code / MCP clients."""
    import os
    from pathlib import Path

    parser = argparse.ArgumentParser(description="WriterAgent Novel MCP Server")
    parser.add_argument("--transport", choices=["stdio", "streamable-http", "sse"], default="stdio")
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--port", type=int, default=8001)
    parser.add_argument(
        "--data-dir",
        default="",
        help="SQLite runtime data directory (defaults to ./.runtime inside a cloned repo, or ~/.writer-agent when launched via uvx)",
    )
    args = parser.parse_args()

    if args.data_dir:
        os.environ["WRITER_AGENT_RUNTIME"] = str(Path(args.data_dir).expanduser().resolve())
    elif "WRITER_AGENT_RUNTIME" not in os.environ:
        cwd = Path.cwd()
        if not (cwd / ".runtime").is_dir() and not (cwd / "apps" / "api" / "writer_agent_api").is_dir():
            os.environ["WRITER_AGENT_RUNTIME"] = str((Path.home() / ".writer-agent").resolve())

    from ..deps import (
        diff_service,
        editor_review_service,
        export_service,
        feature_flags_service,
        gate_service,
        knowledge_store,
        material_service,
        runtime_dir,
        source_extract_service,
        stats_service,
        style_service,
        workspace_service,
    )

    server = build_mcp_server(
        workspace_service,
        material_service,
        knowledge_store,
        gate_service,
        style_service,
        diff_fn=diff_service,
        export_fn=export_service,
        runtime_dir_fn=runtime_dir,
        editor_review_fn=editor_review_service,
        source_extract_fn=source_extract_service,
        feature_flags_fn=feature_flags_service,
        stats_fn=stats_service,
    )
    if args.transport == "stdio":
        server.run(transport="stdio")
    else:
        server.run(transport=args.transport, host=args.host, port=args.port)


if __name__ == "__main__":
    main()
