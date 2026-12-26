"""知识系统统一抽象（KnowledgeStore）与阶段 0 桩实现。

详见 docs/知识系统设计方案.md §4.2。

里程碑 1 只定义接口 + 一个从 workspace.story_assets / 前章拼静态上下文的
最薄实现，供后续里程碑的消费（创作链装配）和演进（图/向量后端）铺路。
"""

from __future__ import annotations

import logging
import uuid
from dataclasses import dataclass, field
from typing import Protocol

from ..llm import LlmError, require_llm_configured

logger = logging.getLogger(__name__)

_CHARACTER_STATE_FIELD_MAP: dict[str, str] = {
    "currentIdentity": "current_identity",
    "current_identity": "current_identity",
    "identity": "current_identity",
    "currentGoal": "current_goal",
    "current_goal": "current_goal",
    "goal": "current_goal",
    "currentLocation": "current_location",
    "current_location": "current_location",
    "location": "current_location",
    "currentStatus": "current_status",
    "current_status": "current_status",
    "status": "current_status",
    "resource": "current_resource",
    "resources": "current_resource",
    "currentResource": "current_resource",
    "currentResources": "current_resource",
    "current_resource": "current_resource",
    "current_resources": "current_resource",
    "relationshipChange": "current_relationship_change",
    "currentRelationshipChange": "current_relationship_change",
    "current_relationship_change": "current_relationship_change",
    "publicImage": "current_public_image",
    "currentPublicImage": "current_public_image",
    "current_public_image": "current_public_image",
    "secret": "current_secret",
    "currentSecret": "current_secret",
    "current_secret": "current_secret",
    "isFlashback": "is_flashback",
    "is_flashback": "is_flashback",
}


def apply_character_state_changes(
    workspace,
    project_id: str,
    chapter_id: str,
    raw_changes: list,
) -> int:
    """Persist extracted character state changes using the 3-arg WorkspaceService API."""
    if not raw_changes:
        return 0
    try:
        all_chars = workspace.list_characters(project_id)
    except Exception:
        logger.warning(
            "Failed to list characters while syncing states project_id=%s chapter_id=%s",
            project_id,
            chapter_id,
            exc_info=True,
        )
        return 0

    state_count = 0
    for change in raw_changes:
        if not isinstance(change, dict):
            continue
        name = str(change.get("name") or "").strip()
        cid = str(change.get("characterId") or change.get("character_id") or "").strip()
        matched = next(
            (
                c
                for c in all_chars
                if (cid and str(c.get("id") or "") == cid)
                or (name and str(c.get("name") or "").strip() == name)
            ),
            None,
        )
        if not matched or not matched.get("id"):
            continue
        payload: dict[str, object] = {
            "character_id": str(matched["id"]),
            "chapter_id": chapter_id,
        }
        for src_key, dst_col in _CHARACTER_STATE_FIELD_MAP.items():
            if src_key not in change:
                continue
            val = change.get(src_key)
            if dst_col == "is_flashback":
                if val is not None:
                    payload[dst_col] = bool(val) if not isinstance(val, str) else val.strip().lower() in ("1", "true", "yes")
            elif val:
                payload[dst_col] = str(val)
        if len(payload) > 2:
            try:
                workspace.upsert_character_state(
                    project_id,
                    f"cstate-{uuid.uuid4().hex[:10]}",
                    payload,
                )
                state_count += 1
            except Exception:
                logger.warning(
                    "Failed to upsert character_state project_id=%s chapter_id=%s character_id=%s",
                    project_id,
                    chapter_id,
                    matched.get("id"),
                    exc_info=True,
                )
    return state_count


@dataclass
class ChapterIntent:
    """写前装配的章节意图（里程碑 2 起消费）。"""

    chapter_id: str | None = None
    goal: str = ""


@dataclass
class WritingContext:
    """装配结果。sections 为分类文本，text 为拼好的完整上下文。"""

    sections: dict[str, str] = field(default_factory=dict)
    text: str = ""
    token_estimate: int = 0


@dataclass
class ExtractResult:
    """写后提取结果（里程碑 4 实现真实逻辑）。"""

    updated: bool = False
    notes: str = ""


@dataclass
class Answer:
    text: str = ""


@dataclass
class Issue:
    severity: str = "info"  # info / warning / error
    message: str = ""


class KnowledgeStore(Protocol):
    """知识系统的统一抽象。上层 service 只认这个接口。"""

    async def assemble_context(
        self, project_id: str, chapter_intent: ChapterIntent | None = None
    ) -> WritingContext:
        """写前：组装创作上下文。"""
        ...

    async def extract_and_update(
        self, project_id: str, chapter_id: str, chapter_text: str
    ) -> ExtractResult:
        """写后：从成稿提取并回写知识。"""
        ...

    async def query(self, project_id: str, question: str) -> Answer:
        """自然语言查询。"""
        ...

    async def verify_consistency(self, project_id: str, chapter_id: str) -> list[Issue]:
        """一致性检查。"""
        ...


class StubKnowledgeStore:
    """阶段 0 桩实现：从 workspace 的 story_assets + 前一章正文拼静态上下文。

    - 不做任何 LLM 调用，纯本地拼装。
    - 不修改任何数据（extract_and_update / verify_consistency 暂为空操作）。
    - 依赖 WorkspaceService 的同步方法，因此内部是同步实现，但接口声明为 async，
      以便未来替换为真实的异步后端（SQLite+图+向量）时不破坏上层。
    """

    def __init__(self, workspace) -> None:
        # 避免循环 import，workspace 以 duck-typing 注入
        self._ws = workspace

    def _asset_lines(self, project_id: str) -> list[str]:
        try:
            assets = self._ws.list_story_assets(project_id)
        except Exception:
            return []
        grouped: dict[str, list[str]] = {}
        type_label = {
            "story_core": "故事核",
            "worldbuilding": "世界观",
            "outline": "大纲",
            "character": "人物",
            "foreshadow": "伏笔",
            "note": "笔记",
        }
        for a in assets:
            label = type_label.get(a.type, a.type)
            grouped.setdefault(label, []).append(f"- {a.title}：{a.content}")
        lines: list[str] = []
        for label, items in grouped.items():
            lines.append(f"【{label}】")
            lines.extend(items)
        return lines

    def _previous_chapter_text(self, project_id: str, chapter_intent: ChapterIntent | None) -> str:
        if not chapter_intent or not chapter_intent.chapter_id:
            return ""
        try:
            chapters = self._ws.list_chapters(project_id)
        except Exception:
            return ""
        target = chapter_intent.chapter_id
        prev = None
        for idx, ch in enumerate(chapters):
            if ch.id == target and idx > 0:
                prev = chapters[idx - 1]
                break
        if not prev or not prev.content:
            return ""
        snippet = prev.content[:600]
        return f"【前一章 {prev.title}（节选）】\n{snippet}"

    async def assemble_context(
        self, project_id: str, chapter_intent: ChapterIntent | None = None
    ) -> WritingContext:
        asset_lines = self._asset_lines(project_id)
        prev_text = self._previous_chapter_text(project_id, chapter_intent)
        sections = {"assets": "\n".join(asset_lines), "previous_chapter": prev_text}
        parts = [p for p in (sections["assets"], sections["previous_chapter"]) if p]
        text = "\n\n".join(parts)
        token_estimate = int(len(text) / 1.5)
        return WritingContext(sections=sections, text=text, token_estimate=token_estimate)

    async def extract_and_update(
        self, project_id: str, chapter_id: str, chapter_text: str
    ) -> ExtractResult:
        return ExtractResult(updated=False, notes="stub: 提取能力待里程碑 4 实现")

    async def query(self, project_id: str, question: str) -> Answer:
        return Answer(text="（知识系统查询能力待后续里程碑实现）")

    async def verify_consistency(self, project_id: str, chapter_id: str) -> list[Issue]:
        return []


class RealKnowledgeStore:
    """真实装配器：前章摘要 + 按需筛选 + token 预算。

    装配优先级（总预算约 6000 token）：
    1. L1 必装：故事核 + 世界观规则（全文，强约束且通常短）
    2. L4 记忆：最近 3 章摘要（不是全文）+ 紧邻前章结尾 200 字（衔接感）
    3. L2 相关：本章相关角色（goal 提及 + 最近 2 章出场）+ 未回收伏笔
    4. L1 补充：大纲（如不超预算）
    超预算时按 4→3（砍大纲/远端伏笔/前章结尾）降级，保 1+2。

    依赖 WorkspaceService 的同步方法，故内部同步实现，但接口声明为 async，
    与 ``StubKnowledgeStore`` 对齐，便于上层 ``asyncio.run`` 包装。
    """

    TOTAL_BUDGET = 6000

    def __init__(self, workspace, summarizer=None, verifier=None, llm=None) -> None:
        self._ws = workspace
        self._summarizer = summarizer
        self._verifier = verifier
        self._llm = llm

    # ─── 内部装配素材获取 ─────────────────────────────────

    def _assets_by_type(self, project_id: str) -> dict[str, list]:
        try:
            assets = self._ws.list_story_assets(project_id)
        except Exception:
            assets = []
        by: dict[str, list] = {}
        for a in assets:
            by.setdefault(a.type, []).append(a)
        return by

    def _recent_summaries(self, project_id: str, n: int = 3) -> list[dict]:
        try:
            sums = self._ws.list_chapter_summaries(project_id)
            return sums[-n:] if sums else []
        except Exception:
            return []

    def _previous_chapter_tail(self, project_id: str, chapter_intent: ChapterIntent | None) -> str:
        """紧邻目标章之前一章的正文结尾 200 字（衔接感）。"""
        if not chapter_intent or not chapter_intent.chapter_id:
            return ""
        try:
            chapters = self._ws.list_chapters(project_id)
        except Exception:
            return ""
        for idx, ch in enumerate(chapters):
            if ch.id == chapter_intent.chapter_id and idx > 0:
                prev = chapters[idx - 1]
                return prev.content[-200:] if prev.content else ""
        return ""

    def _relevant_characters(
        self, project_id: str, goal: str, recent_summaries: list[dict]
    ) -> list:
        """按 goal 命中 + 最近 2 章出场筛选相关角色；无相关则降级取前 3。"""
        by = self._assets_by_type(project_id)
        chars = by.get("character", [])
        if not chars:
            return []
        # 最近 2 章摘要里出现过的角色名
        recent_names: set[str] = set()
        for s in recent_summaries[-2:]:
            for name in (s.get("characters_present") or []):
                if name:
                    recent_names.add(name)
        scored: list[tuple[int, object]] = []
        for c in chars:
            score = 0
            if c.title in goal:
                score += 2
            if any(name and name in c.title for name in recent_names):
                score += 1
            if c.title in recent_names:
                score += 1
            scored.append((score, c))
        scored.sort(key=lambda x: -x[0])
        # 有相关则取相关的前 5；无相关则取前 3
        if any(s > 0 for s, _ in scored):
            picked = [c for _, c in scored[:5]]
        else:
            picked = [c for _, c in scored[:3]]
        return picked

    # ─── KnowledgeStore 接口实现 ──────────────────────────

    async def assemble_context(
        self, project_id: str, chapter_intent: ChapterIntent | None = None
    ) -> WritingContext:
        by = self._assets_by_type(project_id)
        goal = (chapter_intent.goal if chapter_intent else "") or ""
        recent = self._recent_summaries(project_id, 3)
        sections: dict[str, str] = {}

        # L1 必装：故事核 + 世界观规则
        sections["story_core"] = "\n".join(
            f"- {a.title}：{a.content}" for a in by.get("story_core", [])
        )
        sections["worldbuilding"] = "\n".join(
            f"- {a.title}：{a.content}" for a in by.get("worldbuilding", [])
        )

        # L4 记忆：近章摘要（不是全文）
        summary_lines: list[str] = []
        for s in recent:
            ch_label = s.get("chapter_order", "?")
            summary_lines.append(f"【第{ch_label}章摘要】{s.get('summary', '')}")
            ev = s.get("key_events") or []
            if ev:
                summary_lines.append(f"  关键：{'；'.join(str(e) for e in ev[:3])}")
        sections["recent_summaries"] = "\n".join(summary_lines)

        # 前章结尾（衔接感）
        sections["previous_tail"] = self._previous_chapter_tail(project_id, chapter_intent)

        # L2 相关：角色 + 未回收伏笔
        chars = self._relevant_characters(project_id, goal, recent)
        sections["characters"] = "\n".join(f"- {c.title}：{c.content}" for c in chars)
        fore = by.get("foreshadow", [])
        sections["foreshadowing"] = "\n".join(f"- {f.title}：{f.content}" for f in fore[:8])

        # L1 补充：大纲（低优先级，超预算优先砍）
        sections["outline"] = "\n".join(
            f"- {o.title}：{o.content[:200]}" for o in by.get("outline", [])[:2]
        )

        # ─── token 预算裁剪 ───────────────────────────────
        # 顺序即优先级：靠前必保，靠后超预算可跳过。
        order = [
            "story_core",
            "worldbuilding",
            "recent_summaries",
            "previous_tail",
            "characters",
            "foreshadowing",
            "outline",
        ]
        # 低优先级段：超预算时允许跳过（保 1+2 = 故事核/世界观/近章摘要）
        droppable = {"outline", "foreshadowing", "previous_tail"}
        kept: dict[str, str] = {}
        used = 0
        for key in order:
            text = sections.get(key, "")
            if not text:
                continue
            t = int(len(text) / 1.5)
            if used + t > self.TOTAL_BUDGET and key in droppable:
                continue  # 低优先级超预算则跳过
            kept[key] = text
            used += t

        # 组装最终文本
        label_map = {
            "story_core": "故事核",
            "worldbuilding": "世界观规则",
            "recent_summaries": "近章摘要",
            "previous_tail": "前章结尾",
            "characters": "相关人物",
            "foreshadowing": "伏笔",
            "outline": "大纲",
        }
        parts = [f"【{label_map.get(k, k)}】\n{v}" for k, v in kept.items() if v]
        return WritingContext(
            sections=kept, text="\n\n".join(parts), token_estimate=used
        )

    async def extract_and_update(
        self, project_id: str, chapter_id: str, chapter_text: str
    ) -> ExtractResult:
        """写后提取：生成章节摘要 + 把 foreshadowingProgress 回写为伏笔事件 + 回写角色状态。"""
        if not self._summarizer:
            return ExtractResult(updated=False, notes="无 summarizer")
        try:
            ch = self._ws.get_chapter(project_id, chapter_id)
            result = self._summarizer.summarize_and_save(
                chapter_id,
                project_id,
                ch.title,
                chapter_text,
                source="auto",
                require_llm=False,
            )
            order = getattr(ch, "chapter_order", None)
            raw_events = (
                result.get("foreshadowingProgress")
                or result.get("foreshadowing_progress")
                or []
            )
            events: list[dict] = []
            for fp in raw_events:
                if isinstance(fp, dict):
                    events.append(
                        {
                            "chapter_order": order,
                            "action": fp.get("action"),
                            "description": fp.get("description"),
                            "foreshadow_id": fp.get("foreshadowId") or fp.get("foreshadow_id"),
                        }
                    )
            self._ws.replace_foreshadowing_events(chapter_id, project_id, events, sync_to_ledger=True)
            events_added = sum(
                1
                for e in events
                if e.get("action") in ("planted", "advancing", "resolved")
                and (e.get("description") or "").strip()
            )
            raw_changes = (
                result.get("characterStateChanges")
                or result.get("character_state_changes")
                or []
            )
            state_count = apply_character_state_changes(
                self._ws, project_id, chapter_id, raw_changes
            )
            return ExtractResult(
                updated=True,
                notes=f"已生成摘要，记录 {events_added} 条伏笔事件，{state_count} 个角色状态变化",
            )
        except LlmError:
            raise
        except Exception as e:
            logger.warning(
                "extract_and_update failed project_id=%s chapter_id=%s",
                project_id,
                chapter_id,
                exc_info=True,
            )
            return ExtractResult(updated=False, notes=f"提取失败：{e}")

    def _build_structured_query_context(self, project_id: str, question: str, base_text: str) -> str:
        """5B-P2-3: 聚合 v1.2 结构化表（角色/状态/关系/词条/伏笔/时间线/全量摘要/便签），供 knowledge-query 检索。"""
        parts: list[str] = [base_text] if (base_text or "").strip() else []
        q_lower = (question or "").lower()

        try:
            chars = self._ws.list_characters(project_id) or []
            states = self._ws.get_effective_character_states_before(project_id, target_chapter_order=None) or []
            st_by_cid = {str(s.get("characterId") or ""): s for s in states}
            if chars:
                c_lines: list[str] = []
                for c in chars[:30]:
                    cid = str(c.get("id") or "")
                    st = st_by_cid.get(cid) or {}
                    aliases = "、".join(str(a) for a in (c.get("aliases") or []) if str(a).strip())
                    alias_str = f"（别名：{aliases}）" if aliases else ""
                    state_bits = [
                        f"地点={st.get('currentLocation')}" if st.get("currentLocation") else "",
                        f"状态={st.get('currentStatus')}" if st.get("currentStatus") else "",
                        f"目标={st.get('currentGoal')}" if st.get("currentGoal") else "",
                        f"秘密={st.get('currentSecret')}" if st.get("currentSecret") else "",
                        "已退场/死亡" if st.get("isDeceased") else "",
                    ]
                    state_txt = "；".join(b for b in state_bits if b)
                    desc = c.get("primaryFunction") or c.get("externalGoal") or c.get("bottomLine") or ""
                    c_lines.append(
                        f"- {c.get('name', '?')}{alias_str} [{c.get('storyRole', '')}]：{desc}"
                        + (f"｜当前：{state_txt}" if state_txt else "")
                    )
                parts.append("【角色档案与最新状态】\n" + "\n".join(c_lines))
        except Exception:
            logger.debug("query: failed reading characters/states", exc_info=True)

        try:
            rels = self._ws.list_relationships(project_id) or []
            if rels:
                chars_map = {str(c.get("id") or ""): str(c.get("name") or "") for c in (self._ws.list_characters(project_id) or [])}
                r_lines = [
                    f"- {chars_map.get(str(r.get('characterIdA') or r.get('sourceCharacterId') or ''), r.get('characterIdA') or r.get('sourceCharacterId'))} → "
                    f"{chars_map.get(str(r.get('characterIdB') or r.get('targetCharacterId') or ''), r.get('characterIdB') or r.get('targetCharacterId'))}"
                    f"（{r.get('relLabel') or r.get('relType') or r.get('relationType', '')}）：{r.get('description', '')}"
                    for r in rels[:30]
                ]
                parts.append("【人物关系】\n" + "\n".join(r_lines))
        except Exception:
            logger.debug("query: failed reading relationships", exc_info=True)

        try:
            lores = self._ws.list_lore_entries(project_id, limit=80) or []
            if lores:
                def _lore_score(e: dict) -> tuple[int, int]:
                    name = str(e.get("name") or "").lower()
                    aliases = [str(a).lower() for a in (e.get("aliases") or [])]
                    hit = int(bool(q_lower and ((name and name in q_lower) or any(a and a in q_lower for a in aliases))))
                    return (hit, int(bool(e.get("isCoreRule"))))
                ordered_lores = sorted(lores, key=_lore_score, reverse=True)[:30]
                l_lines = [
                    f"- [{e.get('category', 'other')}] {e.get('name', '')}"
                    + (f"（{'、'.join(e.get('aliases') or [])}）" if e.get("aliases") else "")
                    + f"：{e.get('summary') or ''} {str(e.get('detail') or '')[:180]}".rstrip()
                    for e in ordered_lores
                ]
                parts.append("【世界观词条百科】\n" + "\n".join(l_lines))
        except Exception:
            logger.debug("query: failed reading lore_entries", exc_info=True)

        try:
            fshows = self._ws.list_foreshadows(project_id) or []
            if fshows:
                f_lines = [
                    f"- [{f.get('status', 'planted')}] {f.get('code', '')} {f.get('title', '')}："
                    f"表象={f.get('surfaceTrace', '')}；真相={f.get('truePointer', '')}"
                    for f in fshows[:30]
                ]
                parts.append("【伏笔台账】\n" + "\n".join(f_lines))
        except Exception:
            logger.debug("query: failed reading foreshadows", exc_info=True)

        try:
            events = self._ws.list_timeline_events(project_id) or []
            if events:
                t_lines: list[str] = []
                for e in events[-20:]:
                    when = e.get("storyTime") or f"第{e.get('chapterOrder', '?')}章"
                    t_lines.append(f"- [{when}] {e.get('title', '')}：{e.get('description', '')}")
                parts.append("【时间线节点】\n" + "\n".join(t_lines))
        except Exception:
            logger.debug("query: failed reading timeline_events", exc_info=True)

        try:
            sums = self._ws.list_chapter_summaries(project_id) or []
            if sums:
                s_lines = [
                    f"- 第{s.get('chapter_order', '?')}章：{s.get('summary', '')}"
                    for s in sums[-15:]
                ]
                parts.append("【全书章节摘要索引】\n" + "\n".join(s_lines))
        except Exception:
            logger.debug("query: failed reading chapter_summaries", exc_info=True)

        return "\n\n".join(p for p in parts if p)

    async def query(self, project_id: str, question: str) -> Answer:
        """自然语言查询：装配项目基础与 v1.2 全量结构化知识 + LLM 回答。"""
        require_llm_configured(self._llm)
        if not self._llm or not getattr(self._llm, "is_real", False):
            return Answer(text="（知识查询需要 LLM，当前不可用）")
        try:
            ctx = await self.assemble_context(project_id, None)
            full_context = self._build_structured_query_context(project_id, question, ctx.text)
            from ..llm.prompts import knowledge_query_messages

            resp = self._llm.chat(
                knowledge_query_messages(full_context, question),
                temperature=0.3,
            )
            return Answer(text=(resp.text or "").strip() or "（无回答）")
        except LlmError:
            raise
        except Exception as e:
            logger.warning("knowledge query failed project_id=%s", project_id, exc_info=True)
            return Answer(text=f"查询失败：{e}")

    async def verify_consistency(self, project_id: str, chapter_id: str) -> list[Issue]:
        """一致性检查：委托 ConsistencyVerifier（无注入则返回空）。"""
        if self._verifier is None:
            return []
        try:
            return self._verifier.verify_chapter(project_id, chapter_id)
        except LlmError:
            raise
        except Exception:
            logger.warning(
                "verify_consistency failed project_id=%s chapter_id=%s",
                project_id,
                chapter_id,
                exc_info=True,
            )
            return []
