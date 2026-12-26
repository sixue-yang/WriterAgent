"""一致性检查器（里程碑 4 + v1.2 AC-08 升级读新表与旧库平滑兼容）。

对比章节正文 vs 故事核 / 世界观与词条 / 角色与前 N-1 章有效状态 / 活跃伏笔 / 时间线 / 禁忌便签，产出 Issue 列表。
- 优先读取 v1.2 结构化表（characters、get_effective_character_states_before、foreshadows、lore_entries、timeline_events、story_assets[note]）；
- 若旧项目新表均为空，自动无损回退读取旧 story_assets(character/foreshadow/worldbuilding)。
"""

from __future__ import annotations

import logging

from ..knowledge.store import Issue
from ..llm import BaseLLMClient, LlmError, require_llm_configured
from ..llm.prompts import extract_json, verify_chapter_messages

logger = logging.getLogger(__name__)


class ConsistencyVerifier:
    """一致性检查器：对比章节正文 vs 设定/角色/状态/伏笔/词条/时间线，产出 Issue 列表。"""

    def __init__(self, workspace, llm: BaseLLMClient | None = None) -> None:
        self.workspace = workspace
        self._llm = llm

    def build_verify_context(self, project_id: str, chapter_id: str) -> dict[str, str]:
        """构建一致性检查上下文（优先读 v1.2 结构化表，空表时无缝回退旧 story_assets，AC-08）。"""
        chapter = self.workspace.get_chapter(project_id, chapter_id)
        target_order = getattr(chapter, "chapter_order", None)

        try:
            assets = self.workspace.list_story_assets(project_id)
        except Exception:
            assets = []

        def _by_asset(t: str) -> str:
            return "\n".join(
                f"- {a.title}：{a.content}" for a in assets if a.type == t and (a.content or "").strip()
            )

        story_core_text = _by_asset("story_core")

        # 1) 世界观 + 词条百科 + 截至本章时间线 + 禁忌便签
        world_parts: list[str] = []
        wb_asset_text = _by_asset("worldbuilding")
        if wb_asset_text:
            world_parts.append(wb_asset_text)

        try:
            lore_entries = self.workspace.list_lore_entries(project_id, limit=30)
        except Exception:
            lore_entries = []
        if lore_entries:
            lore_lines = []
            for entry in lore_entries:
                core_tag = "[核心铁律] " if entry.get("isCoreRule") else ""
                aliases = entry.get("aliases") or []
                alias_str = f"（别名：{'/'.join(aliases[:3])}）" if aliases else ""
                desc = (entry.get("summary") or entry.get("detail") or "").strip()[:180]
                lore_lines.append(f"- {core_tag}[{entry.get('category', 'other')}] {entry.get('name', '')}{alias_str}：{desc}")
            world_parts.append("【世界词条】\n" + "\n".join(lore_lines))

        try:
            timeline_events = self.workspace.list_timeline_events(
                project_id,
                chapter_order_max=target_order,
            )
        except Exception:
            timeline_events = []
        if timeline_events:
            tl_lines = []
            for ev in timeline_events[-15:]:
                st = f"[{ev.get('storyTime')}] " if ev.get("storyTime") else ""
                ch_tag = f"(第{ev.get('chapterOrder')}章) " if ev.get("chapterOrder") is not None else "(背景史) "
                impact = f" → {ev.get('impact')}" if ev.get("impact") else ""
                tl_lines.append(f"- {st}{ch_tag}{ev.get('title', '')}：{ev.get('description', '')}{impact}")
            world_parts.append("【时间线节点】\n" + "\n".join(tl_lines))

        note_text = _by_asset("note")
        if note_text:
            world_parts.append("【创作禁忌与雷区便签】\n" + note_text)

        worldbuilding_text = "\n\n".join(p for p in world_parts if p)

        # 2) 角色 + 前 N-1 章跨章回溯有效状态（含死亡/退场红标）；新表为空时回退旧 story_assets(character)
        try:
            chars = self.workspace.list_characters(project_id)
        except Exception:
            chars = []
        try:
            effective_states = self.workspace.get_effective_character_states_before(
                project_id,
                target_chapter_order=target_order,
            )
        except Exception:
            effective_states = []
        state_by_cid = {str(st.get("characterId") or ""): st for st in effective_states}

        if chars:
            char_lines: list[str] = []
            for c in chars[:25]:
                cid = str(c.get("id") or "")
                st = state_by_cid.get(cid)
                line = (
                    f"- {c.get('name', '?')}({c.get('storyRole', '')})："
                    f"功能={c.get('primaryFunction', '')}；目标={c.get('externalGoal', '')}；底线={c.get('bottomLine', '')}"
                )
                if st:
                    st_bits: list[str] = []
                    if st.get("currentIdentity"):
                        st_bits.append(f"身份={st['currentIdentity']}")
                    if st.get("currentLocation"):
                        st_bits.append(f"位置={st['currentLocation']}")
                    if st.get("currentStatus"):
                        st_bits.append(f"状态={st['currentStatus']}")
                    if st.get("currentGoal"):
                        st_bits.append(f"当前目标={st['currentGoal']}")
                    if st.get("currentResource"):
                        st_bits.append(f"资源={st['currentResource']}")
                    if st.get("currentSecret"):
                        st_bits.append(f"秘密={st['currentSecret']}")
                    if st.get("isDeceased"):
                        st_bits.append("[已死亡/退场 · 严禁复活串场]")
                    if st_bits:
                        line += " | 前章状态：" + "；".join(st_bits)
                char_lines.append(line)
            characters_text = "\n".join(char_lines)
        else:
            characters_text = _by_asset("character")

        # 3) 活跃伏笔台账（planted/advancing）+ 未回收伏笔事件；均空时回退旧 story_assets(foreshadow)
        foreshadow_lines: list[str] = []
        try:
            ledger_fs = self.workspace.list_foreshadows(project_id)
        except Exception:
            ledger_fs = []
        active_ledger = [f for f in ledger_fs if str(f.get("status") or "") in ("planted", "advancing")]
        for f in active_ledger[:20]:
            code = f"{f.get('code')} " if f.get("code") else ""
            foreshadow_lines.append(
                f"- [台账/{f.get('status')}] {code}{f.get('title', '')}：表层={f.get('surfaceTrace', '')}；真实指向={f.get('truePointer', '')}"
            )

        try:
            unresolved_events = self.workspace.list_unresolved_foreshadowing(project_id)
        except Exception:
            unresolved_events = []
        for u in unresolved_events[:15]:
            foreshadow_lines.append(f"- [正文事件] {u.get('description', '')}")

        if not foreshadow_lines:
            legacy_fs = _by_asset("foreshadow")
            if legacy_fs:
                foreshadow_lines.append(legacy_fs)

        unresolved_text = "\n".join(foreshadow_lines) or "（无）"

        return {
            "story_core": story_core_text,
            "worldbuilding": worldbuilding_text,
            "characters": characters_text,
            "unresolved_foreshadowing": unresolved_text,
        }

    def verify_chapter(self, project_id: str, chapter_id: str) -> list[Issue]:
        """对给定章节做一致性检查。项目或章节不存在时抛 KeyError，由路由统一映射为 404。"""
        self.workspace.ensure_project(project_id)
        chapter = self.workspace.get_chapter(project_id, chapter_id)
        ctx = self.build_verify_context(project_id, chapter_id)

        require_llm_configured(self._llm)

        if self._llm is None or not getattr(self._llm, "is_real", False):
            # P2-2：LLM 不可用时返回明确的 info Issue，让用户知道是降级态，
            # 而非空列表（空列表会让人误以为完美一致）。
            return [Issue(severity="info", message="LLM 不可用，未执行真实一致性检查")]

        try:
            resp = self._llm.chat(
                verify_chapter_messages(
                    ctx["story_core"],
                    ctx["worldbuilding"],
                    ctx["characters"],
                    ctx["unresolved_foreshadowing"],
                    chapter.title,
                    chapter.content,
                ),
                temperature=0.2,
            )
            data = extract_json(resp.text)
            issues: list[Issue] = []
            if isinstance(data, dict) and isinstance(data.get("issues"), list):
                for it in data["issues"]:
                    if isinstance(it, dict):
                        issues.append(
                            Issue(
                                severity=str(it.get("severity", "warning")),
                                message=str(it.get("message", "")),
                            )
                        )
            return issues
        except LlmError:
            raise
        except Exception:
            logger.warning(
                "Consistency verification LLM call failed for project_id=%s chapter_id=%s",
                project_id,
                chapter_id,
                exc_info=True,
            )
            # P2-2：异常降级时也给出明确的 info Issue，避免空列表误导。
            return [Issue(severity="info", message="LLM 检查异常，未执行真实一致性检查")]
