"""创作链服务（里程碑 2）：基于知识系统装配的上下文，用 LLM 生成下一章正文。

设计要点：
- 复用 ``KnowledgeStore.assemble_context`` 装配创作上下文（知识系统首次被消费）。
- LLM 不可用时降级返回占位提示，保证服务不挂。
- 生成的正文以 draft 状态落库为新章节。
- ``generate_chapter_stream`` 流式 yield 文本 delta（不落库，前端拿全文后落库）。
- ``generate_outline`` 基于设定生成 N 章大纲并落为 outline 资产。
"""

from __future__ import annotations

import asyncio
import json
import logging
import re
from collections.abc import Coroutine, Iterator
from typing import Any

from ..knowledge import ChapterIntent, KnowledgeStore, WritingContext
from ..llm import BaseLLMClient, LlmError, require_llm_configured
from ..llm.prompts import (
    extract_json,
    generate_chapter_messages,
    generate_outline_messages,
)
from ..schemas import (
    ChapterResponse,
    ContextPreview,
    ContextPreviewSection,
    GenerateChapterRequest,
    GenerateChapterResponse,
    GenerateOutlineRequest,
    GenerateOutlineResponse,
    OutlineItem,
)

logger = logging.getLogger(__name__)


class ChapterLockedError(PermissionError):
    """Raised when attempting to overwrite a locked chapter."""

    status_code: int = 409
    code: str = "CHAPTER_LOCKED"

    def __init__(
        self,
        detail: str = "本章已定稿锁定，为保护定稿已阻止修改。如需改动，请先点击“解锁章节”。",
    ) -> None:
        super().__init__(detail)
        self.detail = detail


def run_coro_blocking(coro: Coroutine):
    """在同步代码里跑协程，无论当前线程有没有运行中的事件循环。

    背景：本服务的方法既被同步 REST 端点调用，也被 async SSE 路径经
    ``to_thread`` 间接调用。裸 ``asyncio.run`` 在后者会抛
    ``RuntimeError: asyncio.run() cannot be called from a running event loop``，
    而调用点的 ``except`` 会把它吞成"空上下文"——正文在没有故事核、
    没有前章、没有角色的情况下照样生成，且用户完全不知道。
    """
    try:
        asyncio.get_running_loop()
    except RuntimeError:
        return asyncio.run(coro)  # 无运行中的 loop：正常路径
    # 有运行中的 loop：不能嵌套 asyncio.run，改在独立线程里跑一个新 loop
    import concurrent.futures

    with concurrent.futures.ThreadPoolExecutor(max_workers=1) as pool:
        return pool.submit(asyncio.run, coro).result()


_LABEL_MAP = {
    "story_core": "故事核",
    "worldbuilding": "世界观规则",
    "world_iron_rules": "世界观核心铁律",
    "author_notes": "禁忌与创作便签",
    "lore_recall": "场景相关词条",
    "recent_summaries": "近章摘要",
    "previous_tail": "前章结尾",
    "characters": "相关人物",
    "character_states": "角色状态",
    "foreshadowing": "伏笔",
    "foreshadows": "伏笔计划",
    "active_foreshadows": "活跃伏笔",
    "volume_outline": "当前卷纲",
    "chapter_outline": "当前章纲",
    "timeline_recent": "近期时间线",
    "style_anchor": "风格锚点",
    "constitution": "创作宪法",
    "phase_execution": "当前阶段规约",
    "outline": "大纲",
    "assets": "资产",
    "previous_chapter": "前一章",
}


class CreationService:
    """「续写下一章」生成服务。"""

    def __init__(
        self,
        workspace,
        knowledge: KnowledgeStore,
        llm: BaseLLMClient | None = None,
        *,
        style_service: Any = None,
    ) -> None:
        self.workspace = workspace
        self.knowledge = knowledge
        self._llm = llm
        self.style_service = style_service

    @staticmethod
    def _normalize_str_list(value: Any) -> list[str]:
        if value is None:
            return []
        if isinstance(value, str):
            parts = [s.strip() for s in re.split(r"[;\n；]+", value) if s.strip()]
            return parts
        if isinstance(value, (list, tuple)):
            return [s for item in value if (s := str(item or "").strip())]
        s = str(value).strip()
        return [s] if s else []

    def _assemble_ctx(
        self, project_id: str, after_chapter_id: str | None, goal: str
    ) -> WritingContext:
        """组装创作上下文：优先走 P0.5 build_context_blocks，失败降级到旧 assemble_context。"""
        try:
            # P0.5: 新上下文装配（读 characters 表 + character_states + 阶段执行规约 + style_anchor）
            from ..knowledge.context_blocks import build_context_blocks
            phase = ""
            try:
                phase = self.workspace.get_project_phase_state(project_id).get("current_phase") or ""
            except Exception:
                logger.debug("Could not read phase state for project_id=%s", project_id, exc_info=True)
            assembly = build_context_blocks(
                project_id, self.workspace,
                chapter_id=after_chapter_id,
                current_phase=phase,
                token_budget=6000,
                scene_query=goal,
                style_service=self.style_service,
            )
            return WritingContext(
                sections={b.id: b.text for b in assembly.blocks},
                text=assembly.text,
                token_estimate=assembly.token_estimate,
            )
        except Exception:
            logger.warning("build_context_blocks failed, falling back", exc_info=True)
        # 降级：旧 assemble_context
        try:
            return run_coro_blocking(
                self.knowledge.assemble_context(
                    project_id, ChapterIntent(chapter_id=after_chapter_id, goal=goal)
                )
            )
        except Exception:
            # 空上下文会让正文脱离设定生成，必须留下痕迹而不是静默通过
            logger.error(
                "context assembly failed for project=%s; generating with EMPTY context",
                project_id, exc_info=True,
            )
            return WritingContext(sections={}, text="", token_estimate=0)

    def _assemble(self, project_id: str, after_chapter_id: str | None, goal: str) -> str:
        """仅返回装配文本（向后兼容旧调用点）。"""
        return self._assemble_ctx(project_id, after_chapter_id, goal).text

    @staticmethod
    def _build_context_preview(ctx: WritingContext) -> ContextPreview:
        """把 WritingContext.sections 转为前端可读的分段预览。"""
        sections: list[ContextPreviewSection] = []
        for key, text in ctx.sections.items():
            if not text:
                continue
            sections.append(
                ContextPreviewSection(
                    key=key,
                    label=_LABEL_MAP.get(key, key),
                    text=text,
                    tokens=int(len(text) / 1.5),
                )
            )
        return ContextPreview(sections=sections, total_tokens=ctx.token_estimate)

    def _generate_text(self, context_text: str, goal: str) -> str | None:
        """调用 LLM 生成正文；stub/异常时返回 None 触发降级。"""
        require_llm_configured(self._llm)
        if self._llm is None or not getattr(self._llm, "is_real", False):
            return None
        try:
            resp = self._llm.chat(
                generate_chapter_messages(context_text, goal),
                temperature=0.8,
            )
            text = (resp.text or "").strip()
            # 防御性剥离 markdown 代码围栏
            if text.startswith("```"):
                text = text.strip("`").strip()
            return text or None
        except LlmError:
            raise
        except Exception:
            logger.warning("Chapter generation LLM call failed", exc_info=True)
            return None

    def prepare_chapter_draft(self, request: GenerateChapterRequest) -> GenerateChapterResponse:
        """生成可审阅正文草案，不写数据库。"""
        require_llm_configured(self._llm)
        project_id = request.project_id
        context_chapter_id = request.target_chapter_id or request.after_chapter_id
        ctx = self._assemble_ctx(project_id, context_chapter_id, request.user_goal)
        context_text = ctx.text
        content = self._generate_text(context_text, request.user_goal)
        preview = self._build_context_preview(ctx)

        if content is None:
            return GenerateChapterResponse(
                chapter=None,
                content="（尚未配置模型 API Key，请先在「模型与 API」完成配置后重试。）",
                source="fallback",
                contextAssembled=bool(context_text),
                contextPreview=preview,
            )

        target = None
        if request.target_chapter_id:
            target = self.workspace.get_chapter(project_id, request.target_chapter_id)
        return GenerateChapterResponse(
            chapter=target,
            content=content,
            source="llm",
            contextAssembled=bool(context_text),
            contextPreview=preview,
        )

    def generate_chapter(self, request: GenerateChapterRequest) -> GenerateChapterResponse:
        """生成正文并落库。PhaseGraph 使用 prepare_chapter_draft 先审后写。"""
        project_id = request.project_id
        if request.target_chapter_id:
            existing_target = self.workspace.get_chapter(project_id, request.target_chapter_id)
            if existing_target.status == "locked":
                raise ChapterLockedError()
        prepared = self.prepare_chapter_draft(request)
        content = prepared.content
        if prepared.source != "llm" or not content:
            return prepared

        # 有章纲占位时写回目标章节；否则自动新建下一章。
        chapters = self.workspace.list_chapters(project_id)
        if request.target_chapter_id:
            target = next((chapter for chapter in chapters if chapter.id == request.target_chapter_id), None)
            if target is None:
                raise ValueError(f"目标章节不存在：{request.target_chapter_id}")
            chapter = self.workspace.update_chapter(
                project_id,
                target.id,
                content,
                status="draft",
            )
        else:
            next_order = (max((c.chapter_order for c in chapters), default=0) or 0) + 1
            existing_titles = {c.title for c in chapters}
            title = f"第 {next_order} 章"
            n = next_order
            while title in existing_titles:
                n += 1
                title = f"第 {n} 章"

            chapter = self.workspace.create_chapter(
                project_id,
                title=title,
                chapter_order=next_order,
                content=content,
                status="draft",
            )

        # 落库后生成章节摘要（里程碑 3 L4 滚动记忆，简化为同步调用）
        try:
            if self.knowledge and hasattr(self.knowledge, "extract_and_update"):
                run_coro_blocking(
                    self.knowledge.extract_and_update(project_id, chapter.id, content)
                )
        except Exception:
            # 提取失败不阻塞建章，但必须记日志（原来是静默 pass，摘要/伏笔悄悄丢）
            logger.warning(
                "extract_and_update failed for chapter=%s", chapter.id, exc_info=True,
            )

        return GenerateChapterResponse(
            chapter=chapter,
            content=content,
            source="llm",
            contextAssembled=prepared.context_assembled,
            contextPreview=prepared.context_preview,
        )

    def generate_chapter_stream(
        self,
        project_id: str,
        after_chapter_id: str | None,
        user_goal: str,
        *,
        target_chapter_id: str | None = None,
    ) -> Iterator[str]:
        """流式生成下一章正文，逐块 yield 文本 delta。不落库（由前端拿到全文后落库）。"""
        require_llm_configured(self._llm)
        context_chapter_id = target_chapter_id or after_chapter_id
        context_text = self._assemble(project_id, context_chapter_id, user_goal)
        if self._llm is None or not getattr(self._llm, "is_real", False):
            yield "（尚未配置模型 API Key，请先在「模型与 API」完成配置后重试。）"
            return
        try:
            for delta in self._llm.stream(
                generate_chapter_messages(context_text, user_goal),
                temperature=0.8,
            ):
                if delta:
                    yield delta
        except LlmError:
            raise
        except Exception as e:
            logger.warning("Chapter stream generation failed for project_id=%s", project_id, exc_info=True)
            yield f"\n\n[生成中断：{e}]"

    def _build_outline_inputs(self, project_id: str) -> dict[str, str]:
        """聚合大纲生成上下文：优先读 characters/volumes/foreshadows/lore_entries/timeline_events，旧库回退 story_assets（AC-08）。"""
        try:
            assets = self.workspace.list_story_assets(project_id)
        except Exception:
            assets = []

        def _by(t: str) -> str:
            return "\n".join(
                f"- {a.title}：{a.content}" for a in assets if a.type == t and (a.content or "").strip()
            )

        story_core = _by("story_core")
        wb_parts: list[str] = []
        wb_asset = _by("worldbuilding")
        if wb_asset:
            wb_parts.append(wb_asset)

        try:
            core_lore = self.workspace.list_lore_entries(project_id, core_only=True, limit=20)
        except Exception:
            core_lore = []
        if core_lore:
            lore_lines = [
                f"- [{e.get('category', 'rule')}] {e.get('name', '')}：{e.get('summary') or e.get('detail', '')[:120]}"
                for e in core_lore
            ]
            wb_parts.append("【核心世界词条】\n" + "\n".join(lore_lines))

        try:
            volumes = self.workspace.list_volumes(project_id)
        except Exception:
            volumes = []
        if volumes:
            vol_lines = [
                f"- 第{v.get('volumeOrder', '?')}卷《{v.get('title', '')}》：目标={v.get('volumeGoal', '')}；高潮={v.get('climaxPayoff', '')}"
                for v in volumes[:10]
            ]
            wb_parts.append("【分卷规划】\n" + "\n".join(vol_lines))

        try:
            foreshadows = self.workspace.list_foreshadows(project_id)
        except Exception:
            foreshadows = []
        active_fs = [f for f in foreshadows if str(f.get("status") or "") not in ("resolved", "abandoned")]
        if active_fs:
            fs_lines = [
                f"- [{f.get('layer', 'mid')}/{f.get('status', '')}] {f.get('title', '')}：{f.get('surfaceTrace', '')}"
                for f in active_fs[:15]
            ]
            wb_parts.append("【伏笔台账】\n" + "\n".join(fs_lines))

        try:
            tl_events = self.workspace.list_timeline_events(project_id)
        except Exception:
            tl_events = []
        if tl_events:
            tl_lines = [
                f"- [{e.get('storyTime', '')}] {e.get('title', '')}：{e.get('description', '')}"
                for e in tl_events[-12:]
            ]
            wb_parts.append("【时间线节点】\n" + "\n".join(tl_lines))

        note_text = _by("note")
        if note_text:
            wb_parts.append("【禁忌与创作便签】\n" + note_text)

        worldbuilding = "\n\n".join(p for p in wb_parts if p)

        try:
            chars = self.workspace.list_characters(project_id)
        except Exception:
            chars = []
        if chars:
            characters = "\n".join(
                f"- {c.get('name', '?')}({c.get('storyRole', '')})：功能={c.get('primaryFunction', '')}；外欲={c.get('externalGoal', '')}；内缺={c.get('internalGap', '')}"
                for c in chars[:20]
            )
        else:
            characters = _by("character")

        return {
            "story_core": story_core,
            "worldbuilding": worldbuilding,
            "characters": characters,
        }

    def generate_outline(self, request: GenerateOutlineRequest) -> GenerateOutlineResponse:
        """基于故事核/世界观/词条/卷纲/伏笔/时间线/人物生成 N 章大纲，并落 chapter_outlines。"""
        require_llm_configured(self._llm)
        project_id = request.project_id
        target = request.target_count or 10
        user_goal = request.user_goal or ""

        outline_inputs = self._build_outline_inputs(project_id)
        story_core = outline_inputs["story_core"]
        worldbuilding = outline_inputs["worldbuilding"]
        characters = outline_inputs["characters"]

        try:
            existing_count = len(self.workspace.list_chapters(project_id))
        except Exception:
            existing_count = 0

        # LLM 不可用：降级
        if self._llm is None or not getattr(self._llm, "is_real", False):
            return GenerateOutlineResponse(
                outline=[],
                asset_id=None,
                source="fallback",
                message="LLM 不可用，无法生成大纲。",
            )

        try:
            resp = self._llm.chat(
                generate_outline_messages(
                    story_core, worldbuilding, characters,
                    existing_count, target, user_goal,
                ),
                temperature=0.7,
            )
            data = extract_json(resp.text)
            if not isinstance(data, list):
                data = []
            # spike-B：每章落 chapter_outlines 表（13 字段含 participants），不再写 story_assets.content。
            # chapter_outlines.chapter_id FK→chapters.id，故先 create_chapter 空壳再 upsert 章纲。
            items: list[OutlineItem] = []
            for it in data:
                if not isinstance(it, dict):
                    continue
                chapter = it.get("chapter")
                chapter_num = chapter if isinstance(chapter, int) else None
                title = str(it.get("title") or f"第{chapter_num or '?'}章")
                # 1) 创建 chapter 空壳（draft），拿 chapter_id 作章纲 FK
                ch = self.workspace.create_chapter(project_id, title, chapter_order=chapter_num)
                # 2) upsert 章纲 13 字段（participants 必填非空，spike 用 name 占位，P0.6 解析为 characterId）
                participants = self._normalize_str_list(it.get("participants"))
                info_release = self._normalize_str_list(it.get("infoRelease"))
                scene_sequence = self._normalize_str_list(it.get("sceneSequence"))
                foreshadow_actions = self._normalize_str_list(it.get("foreshadowActions"))
                self.workspace.upsert_chapter_outline(project_id, ch.id, {
                    "chapterFunction": it.get("chapterFunction") or "",
                    "protagonistGoal": it.get("protagonistGoal") or "",
                    "externalObstacle": it.get("externalObstacle") or "",
                    "internalObstacle": it.get("internalObstacle") or "",
                    "sceneSequence": scene_sequence,
                    "infoRelease": info_release,
                    "payoffBeat": it.get("payoffBeat") or "",
                    "foreshadowActions": foreshadow_actions,
                    "chapterEndHook": it.get("chapterEndHook") or "",
                    "stateChange": it.get("stateChange") or "",
                    "participants": participants,
                    "status": "draft",
                })
                # OutlineItem 给前端列表展示（扁平兼容旧契约，并回传真实 chapterId）
                items.append(
                    OutlineItem(
                        chapter=chapter_num,
                        chapterId=ch.id,
                        title=title,
                        summary=str(it.get("summary") or it.get("chapterFunction") or ""),
                        key_events=info_release,
                    )
                )

            return GenerateOutlineResponse(
                outline=items,
                asset_id=None,
                source="llm",
            )
        except LlmError:
            raise
        except Exception as e:
            logger.warning("Outline generation failed for project_id=%s", project_id, exc_info=True)
            return GenerateOutlineResponse(
                outline=[],
                asset_id=None,
                source="error",
                message=str(e),
            )

    @staticmethod
    def _format_outline(items: list[OutlineItem], existing_count: int) -> str:
        lines: list[str] = []
        for it in items:
            ch = it.chapter if it.chapter is not None else "?"
            title = it.title or ""
            summary = it.summary or ""
            events = it.key_events
            ev = "；".join(str(e) for e in events) if events else ""
            lines.append(f"【第{ch}章 {title}】{summary}。关键：{ev}")
        return "\n".join(lines) if lines else "（空大纲）"
