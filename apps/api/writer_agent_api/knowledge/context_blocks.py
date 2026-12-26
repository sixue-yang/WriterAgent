"""v1.2 百章级动态上下文装配引擎 V2（RFC v1.1.0 §2.5 / PRD v1.1.0 §3.1 C / B-01~B-03 / AC-01~AC-07）。

优先级（P0~P5，默认总预算 6000 tokens，按 _est_tokens = max(1, (len(t) * 2) // 3) 约 1.5 字/token 估算）：
  P0: constitution (<=300, required) + author_notes (<=800, required 永不裁剪)
  P1: chapter_outline (required when present) + style_anchor (<=600, required when bound)
  P2: story_core + world_iron_rules (合计硬帽 <=800 tokens, required, AUD-01) + previous_tail (<=550, 600-800字自然句界/跨卷转场~300字)
  P3: characters + character_states (合计 <=1100, 破[:8]上限15人 + 前N-1章实时回溯 + 闪回/死亡隔离) + recent_summaries (<=600, 严防未来剧透, 3~5章)
  P4: lore_recall (<=600, Top-5 双路合并去重召回) + active_foreshadows (<=450, 上限10条, 逾期置顶, 严禁resolved/abandoned)
  P5: volume_outline + timeline_recent (合计 <=500, 仅当前章所属卷 + 截至当前章最近8条时间线)
"""

from __future__ import annotations

import logging
import re
from collections import Counter
from dataclasses import dataclass, field
from typing import Any

logger = logging.getLogger(__name__)

_SENTENCE_END_CHARS = frozenset({"。", "！", "？", "!", "?", "”", "」", "』"})
_QUERY_TOKEN_RE = re.compile(r"[\u4e00-\u9fffA-Za-z0-9]{2,}")


def _est_tokens(text: str | None) -> int:
    if not text:
        return 0
    return max(1, (len(text) * 2) // 3)


def _max_chars_for_tokens(max_tokens: int) -> int:
    if max_tokens <= 0:
        return 0
    # Guarantee _est_tokens(result) <= max_tokens: (n * 2) // 3 <= max_tokens -> n <= (max_tokens * 3 + 1) // 2
    return (max_tokens * 3) // 2


def _truncate_to_tokens(
    text: str,
    max_tokens: int,
    suffix: str = "\n…（已按预算截断）",
) -> str:
    if not text or _est_tokens(text) <= max_tokens:
        return text
    max_chars = _max_chars_for_tokens(max_tokens)
    if max_chars <= len(suffix) + 4:
        return text[:max_chars]
    body_limit = max_chars - len(suffix)
    sliced = text[:body_limit]
    # Prefer snapping cleanly to last newline or sentence end within the final 25% window
    min_snap = int(body_limit * 0.72)
    snap_pos = -1
    nl_pos = sliced.rfind("\n")
    if nl_pos >= min_snap:
        snap_pos = nl_pos
    else:
        for i in range(len(sliced) - 1, min_snap - 1, -1):
            if sliced[i] in _SENTENCE_END_CHARS:
                snap_pos = i + 1
                break
    if snap_pos > 0:
        sliced = sliced[:snap_pos]
    out = sliced.rstrip() + suffix
    while _est_tokens(out) > max_tokens and len(sliced) > 1:
        sliced = sliced[:-1]
        out = sliced.rstrip() + suffix
    return out


def _extract_aligned_tail(content: str, *, min_chars: int, target_chars: int, max_chars: int) -> str:
    """Extract chapter tail aligned forward to a natural paragraph or sentence boundary (AC-06)."""
    clean = (content or "").replace("\r\n", "\n").replace("\r", "\n").strip()
    if not clean:
        return ""
    if len(clean) <= max_chars:
        return clean

    # Start slightly before target_chars so forward alignment lands cleanly inside [min_chars, max_chars]
    window_start = max(0, len(clean) - max_chars)
    ideal_start = max(0, len(clean) - target_chars)
    max_start = max(0, len(clean) - min_chars)

    # 1) Look for a paragraph break near ideal_start within [window_start, max_start]
    best_start: int | None = None
    for idx in range(window_start, max_start + 1):
        if clean[idx] == "\n":
            candidate = idx + 1
            while candidate < len(clean) and clean[candidate] in ("\n", " ", "\t"):
                candidate += 1
            if len(clean) - candidate >= min_chars:
                if best_start is None or abs(candidate - ideal_start) < abs(best_start - ideal_start):
                    best_start = candidate

    # 2) If no paragraph boundary found, align forward to a sentence-ending punctuation mark
    if best_start is None:
        for idx in range(window_start, max_start + 1):
            if clean[idx] in _SENTENCE_END_CHARS:
                candidate = idx + 1
                while candidate < len(clean) and clean[candidate] in ("”", "」", "』", '"', " ", "\t", "\n"):
                    candidate += 1
                if len(clean) - candidate >= min_chars:
                    if best_start is None or abs(candidate - ideal_start) < abs(best_start - ideal_start):
                        best_start = candidate

    if best_start is None:
        best_start = ideal_start

    return clean[best_start:].strip()


def _extract_participant_names(participants: Any) -> set[str]:
    names: set[str] = set()
    if not isinstance(participants, list):
        return names
    for item in participants:
        if isinstance(item, str) and item.strip():
            names.add(item.strip())
        elif isinstance(item, dict):
            for k in ("id", "characterId", "character_id", "name"):
                v = str(item.get(k) or "").strip()
                if v:
                    names.add(v)
    return names


@dataclass
class ContextBlock:
    id: str
    group: str
    priority: int  # 0=最高（必保），越大越先丢弃
    required: bool = False
    text: str = ""
    est_tokens: int = 0


@dataclass
class ContextAssembly:
    blocks: list[ContextBlock] = field(default_factory=list)
    text: str = ""
    token_estimate: int = 0
    dropped: list[str] = field(default_factory=list)

    def to_dict(self) -> dict:
        return {
            "blocks": [
                {
                    "id": b.id,
                    "group": b.group,
                    "priority": b.priority,
                    "required": b.required,
                    "est_tokens": b.est_tokens,
                }
                for b in self.blocks
            ],
            "token_estimate": self.token_estimate,
            "dropped": self.dropped,
            "text": self.text,
        }


def build_context_blocks(
    project_id: str,
    workspace,
    *,
    chapter_id: str | None = None,
    current_phase: str = "",
    token_budget: int = 6000,
    style_service=None,
    scene_query: str = "",
) -> ContextAssembly:
    """v1.2 百章级动态上下文装配引擎 V2。"""
    from ..llm.prompt_loader import load_phase_refs
    from ..llm.prompt_templates import CONSTITUTION_SUMMARY

    blocks: list[ContextBlock] = []
    lore_hits_count = 0
    selected_char_count = 0
    author_notes_present = False

    # Preload common workspace data once
    try:
        assets = workspace.list_story_assets(project_id)
    except Exception:
        assets = []
    try:
        chapters = workspace.list_chapters(project_id, include_content=True)
    except TypeError:
        try:
            chapters = workspace.list_chapters(project_id)
        except Exception:
            chapters = []
    except Exception:
        chapters = []

    chapter_by_id = {ch.id: ch for ch in chapters}
    target_chapter = chapter_by_id.get(chapter_id) if chapter_id else None
    if chapter_id and target_chapter is None:
        try:
            target_chapter = workspace.get_chapter(project_id, chapter_id)
        except Exception:
            target_chapter = None
    target_order: int | None = getattr(target_chapter, "chapter_order", None) if target_chapter else None

    # ── P0: constitution (<= 300 tokens, required) ─────────────────────────
    const_text = _truncate_to_tokens(CONSTITUTION_SUMMARY.strip(), 300)
    blocks.append(
        ContextBlock(
            id="constitution",
            group="constitution",
            priority=0,
            required=True,
            text=const_text,
            est_tokens=_est_tokens(const_text),
        )
    )

    # ── P0: author_notes (<= 800 tokens, required, NEVER dropped, AC-03) ───
    note_assets = [a for a in assets if getattr(a, "type", "") == "note" and (a.content or "").strip()]
    if note_assets:
        # Sort by sort_order ASC (pinned/highest priority first)
        note_assets.sort(key=lambda a: int(getattr(a, "sort_order", 0) or 0))
        note_lines = [f"- {a.title}：{a.content.strip()}" for a in note_assets]
        raw_notes = "创作便签与禁忌雷区（绝对遵守）：\n" + "\n".join(note_lines)
        notes_text = _truncate_to_tokens(raw_notes, 800)
        author_notes_present = True
        blocks.append(
            ContextBlock(
                id="author_notes",
                group="constitution",
                priority=0,
                required=True,
                text=notes_text,
                est_tokens=_est_tokens(notes_text),
            )
        )

    # ── P1: writing_params (<= 180 tokens, required, B-04 / Q3 / S-01) ────
    try:
        wp_payload = workspace.get_writing_params(project_id, chapter_id)
        eff = wp_payload.get("effectiveParams") or {}
        pov_mode = str(eff.get("povMode") or "third_limited")
        pov_char = str(eff.get("povCharacterName") or "").strip()
        pacing = str(eff.get("platformPacing") or "custom")
        target_words = int(eff.get("targetWordsPerChapter") or 3000)
        golden_three = bool(eff.get("goldenThreeChaptersGuard", True))
        pacing_role = str(eff.get("chapterPacingRole") or "regular")
        custom_note = str(eff.get("customStyleNote") or "").strip()

        wp_lines = [f"网文参数：目标约{target_words}字｜视角={pov_mode}" + (f"({pov_char})" if pov_char else "") + f"｜节奏={pacing}"]
        if pov_mode == "third_limited":
            wp_lines.append("视角铁律：①禁切非POV角色不可见场景 ②禁直写非POV角色未言明心理 ③意图仅靠动作表情语气外化")
        if pacing == "qidian_deep":
            wp_lines.append("起点锚点：逻辑自洽与草蛇灰线优先，重世界观细节与伏笔铺陈，禁廉价装逼打脸")
        elif pacing == "fanqie_fast":
            wp_lines.append("番茄锚点：开局300字亮冲突，每800字有小爽点或反转，短段高对白，章尾强钩子")
        elif pacing == "jjwxc_emotion":
            wp_lines.append("晋江锚点：重情感拉扯、微表情与潜台词张力，情绪递进自然")
        if golden_three and (target_order is None or target_order <= 3):
            wp_lines.append("黄金三章：强冲突开篇、人设亮明、章尾必留强追读钩子")
        if pacing_role != "regular":
            wp_lines.append(f"本章定位：{pacing_role}")
        if custom_note:
            wp_lines.append(f"备注：{custom_note[:60]}")

        wp_text = _truncate_to_tokens("\n".join(wp_lines), 180)
        blocks.append(
            ContextBlock(
                id="writing_params",
                group="params",
                priority=1,
                required=True,
                text=wp_text,
                est_tokens=_est_tokens(wp_text),
            )
        )
    except Exception:
        pass

    # ── P1: chapter_outline (required when present, IDOR-safe) ─────────────
    outline: dict[str, Any] | None = None
    effective_scene_query = (scene_query or "").strip()
    if chapter_id:
        try:
            outline = workspace.get_chapter_outline(chapter_id, project_id=project_id)
        except TypeError:
            try:
                outline = workspace.get_chapter_outline(chapter_id)
            except Exception:
                outline = None
        except Exception:
            outline = None
        if outline:
            scene_text = "；".join(str(item) for item in (outline.get("sceneSequence") or []))
            outline_query_parts = [
                str(x)
                for x in (
                    outline.get("chapterFunction", ""),
                    outline.get("protagonistGoal", ""),
                    outline.get("externalObstacle", ""),
                    scene_text,
                    outline.get("payoffBeat", ""),
                    outline.get("chapterEndHook", ""),
                )
                if x
            ]
            if not effective_scene_query:
                effective_scene_query = " ".join(outline_query_parts)
            else:
                effective_scene_query = effective_scene_query + " " + " ".join(outline_query_parts)

            participants_list = outline.get("participants") or []
            participants_str = "、".join(
                (p.get("name") if isinstance(p, dict) else str(p))
                for p in participants_list
                if (p.get("name") if isinstance(p, dict) else str(p))
            )
            ot = (
                f"当前章纲《{getattr(target_chapter, 'title', chapter_id)}》：\n"
                f"章节功能：{outline.get('chapterFunction', '')}\n"
                f"主角目标：{outline.get('protagonistGoal', '')}\n"
                f"外部阻碍：{outline.get('externalObstacle', '')}\n"
                f"内部阻碍：{outline.get('internalObstacle', '')}\n"
                f"场景序列：{scene_text}\n"
                f"兑现点：{outline.get('payoffBeat', '')}\n"
                f"章尾钩子：{outline.get('chapterEndHook', '')}\n"
                f"状态变化：{outline.get('stateChange', '')}\n"
                f"出场角色：{participants_str}"
            )
            blocks.append(
                ContextBlock(
                    id="chapter_outline",
                    group="outline",
                    priority=1,
                    required=True,
                    text=ot,
                    est_tokens=_est_tokens(ot),
                )
            )

    # ── P1: style_anchor (<= 600 tokens, required when bound) ──────────────
    if style_service is not None:
        try:
            style_block = style_service.build_style_injection_block(
                project_id,
                scene_query=effective_scene_query,
                limit=2,
            )
            if style_block and style_block.get("text"):
                style_txt = _truncate_to_tokens(str(style_block["text"]), 600)
                blocks.append(
                    ContextBlock(
                        id="style_anchor",
                        group="style",
                        priority=1,
                        required=True,
                        text=style_txt,
                        est_tokens=_est_tokens(style_txt),
                    )
                )
        except Exception:
            pass

    # ── P2: story_core + world_iron_rules (combined hard cap <= 800 tokens, AUD-01 / AC-04) ──
    WORLD_COMBINED_CAP = 800
    story_core_assets = [a for a in assets if getattr(a, "type", "") == "story_core" and (a.content or "").strip()]
    story_core_tokens = 0
    if story_core_assets:
        raw_core = "\n".join(f"故事核：{a.title}\n{a.content.strip()}" for a in story_core_assets)
        core_text = _truncate_to_tokens(raw_core, 260)
        story_core_tokens = _est_tokens(core_text)
        blocks.append(
            ContextBlock(
                id="story_core",
                group="core",
                priority=2,
                required=True,
                text=core_text,
                est_tokens=story_core_tokens,
            )
        )

    iron_rules_budget = max(0, WORLD_COMBINED_CAP - story_core_tokens)
    core_lore_entries: list[dict[str, Any]] = []
    core_lore_ids: set[str] = set()
    try:
        core_lore_entries = workspace.list_lore_entries(project_id, core_only=True, limit=20)
    except Exception:
        core_lore_entries = []

    world_parts: list[str] = []
    if core_lore_entries:
        rule_lines: list[str] = []
        for entry in core_lore_entries:
            core_lore_ids.add(str(entry.get("id") or ""))
            aliases = entry.get("aliases") or []
            alias_tag = f"（别名：{'/'.join(aliases[:3])}）" if aliases else ""
            summary = str(entry.get("summary") or "").strip()
            detail = str(entry.get("detail") or "").strip()
            desc = summary or detail[:120]
            rule_lines.append(f"- [{entry.get('category', 'rule')}] {entry.get('name', '')}{alias_tag}：{desc}")
        world_parts.append("世界观核心铁律：\n" + "\n".join(rule_lines))

    world_assets = [a for a in assets if getattr(a, "type", "") == "worldbuilding" and (a.content or "").strip()]
    if world_assets:
        wb_text = "\n".join(f"世界观：{a.title}\n{a.content.strip()}" for a in world_assets)
        world_parts.append(wb_text)

    if world_parts and iron_rules_budget > 0:
        combined_world = "\n\n".join(world_parts)
        iron_text = _truncate_to_tokens(combined_world, min(800, iron_rules_budget))
        blocks.append(
            ContextBlock(
                id="world_iron_rules",
                group="core",
                priority=2,
                required=True,
                text=iron_text,
                est_tokens=_est_tokens(iron_text),
            )
        )

    # ── P2: previous_tail (<= 550 tokens, 600-800 chars natural boundary + B-02 cross-volume) ──
    if target_chapter is not None and target_order is not None:
        prev_candidates = [
            ch
            for ch in chapters
            if ch.chapter_order < target_order and (ch.content or "").strip()
        ]
        prev_candidates.sort(key=lambda ch: ch.chapter_order, reverse=True)
        if prev_candidates:
            prev_ch = prev_candidates[0]
            prev_vol = getattr(prev_ch, "volume_id", None)
            curr_vol = getattr(target_chapter, "volume_id", None)
            is_cross_volume = (prev_vol != curr_vol) and (prev_vol is not None or curr_vol is not None)
            if is_cross_volume:
                tail_body = _extract_aligned_tail(prev_ch.content, min_chars=240, target_chars=300, max_chars=360)
                tail_text = f"[上卷尾声，注意卷间转场或时间跳跃]\n前章《{prev_ch.title}》结尾：\n{tail_body}"
            else:
                tail_body = _extract_aligned_tail(prev_ch.content, min_chars=600, target_chars=720, max_chars=800)
                tail_text = f"前章《{prev_ch.title}》结尾：\n{tail_body}"
            tail_text = _truncate_to_tokens(tail_text, 550)
            blocks.append(
                ContextBlock(
                    id="previous_tail",
                    group="memory",
                    priority=2,
                    required=False,
                    text=tail_text,
                    est_tokens=_est_tokens(tail_text),
                )
            )

    # ── Pre-fetch past chapter summaries (strictly chapter_order < target_order, ZERO future spoilers!) ──
    try:
        all_sums = workspace.list_chapter_summaries(project_id)
    except Exception:
        all_sums = []
    if target_order is not None:
        past_sums = [s for s in all_sums if int(s.get("chapter_order") or 0) < target_order]
    else:
        past_sums = list(all_sums)
    past_sums.sort(key=lambda s: int(s.get("chapter_order") or 0))
    recent_5_sums = past_sums[-5:]

    # ── P3: characters + character_states (<= 1100 tokens total, breaks chars[:8], up to 15 chars, AC-01/AC-05) ──
    try:
        chars = workspace.list_characters(project_id)
    except Exception:
        chars = []

    try:
        effective_states = workspace.get_effective_character_states_before(
            project_id,
            target_chapter_order=target_order,
        )
    except Exception:
        effective_states = []
    state_by_char_id = {str(st.get("characterId") or ""): st for st in effective_states}

    if chars:
        participant_tokens = _extract_participant_names(outline.get("participants") if outline else [])
        recent_freq: Counter[str] = Counter()
        for s in recent_5_sums:
            for cname in s.get("characters_present") or []:
                clean_name = str(cname or "").strip()
                if clean_name:
                    recent_freq[clean_name] += 1

        def _matches_participants(ch_dict: dict[str, Any]) -> bool:
            if not participant_tokens:
                return False
            cid = str(ch_dict.get("id") or "").strip()
            name = str(ch_dict.get("name") or "").strip()
            aliases = [str(a).strip() for a in (ch_dict.get("aliases") or []) if str(a).strip()]
            if cid and cid in participant_tokens:
                return True
            if name and any(name == tok or name in tok or tok in name for tok in participant_tokens):
                return True
            for al in aliases:
                if any(al == tok or al in tok or tok in al for tok in participant_tokens):
                    return True
            return False

        def _recent_appearance_score(ch_dict: dict[str, Any]) -> int:
            name = str(ch_dict.get("name") or "").strip()
            score = recent_freq.get(name, 0)
            for al in ch_dict.get("aliases") or []:
                score += recent_freq.get(str(al).strip(), 0)
            return score

        tier1: list[dict[str, Any]] = []
        tier1_ids: set[str] = set()
        for c in chars:
            cid = str(c.get("id") or "")
            is_protag = str(c.get("storyRole") or "") == "protagonist"
            is_part = _matches_participants(c)
            is_dead = bool((state_by_char_id.get(cid) or {}).get("isDeceased", False))
            if is_protag or is_part or is_dead:
                tier1.append(c)
                tier1_ids.add(cid)

        tier2_candidates = [c for c in chars if str(c.get("id") or "") not in tier1_ids]
        tier2_candidates.sort(
            key=lambda c: (
                -_recent_appearance_score(c),
                0 if str(c.get("id") or "") in state_by_char_id else 1,
                int(c.get("sortOrder") or 0),
            )
        )
        max_chars_total = 15
        selected_tier1 = tier1[:max_chars_total]
        remaining_slots = max(0, max_chars_total - len(selected_tier1))
        selected_tier2 = tier2_candidates[:remaining_slots]
        selected_chars = selected_tier1 + selected_tier2
        selected_char_count = len(selected_chars)

        char_lines: list[str] = []
        for c in selected_tier1:
            cid = str(c.get("id") or "")
            st = state_by_char_id.get(cid)
            dead_badge = " [已死亡/退场 · 严禁复活串场，除非写明确回忆/闪回]" if (st and st.get("isDeceased")) else ""
            char_lines.append(
                f"- {c.get('name', '?')}({c.get('storyRole', '')}){dead_badge} "
                f"功能={c.get('primaryFunction', '')} 外欲={c.get('externalGoal', '')} "
                f"内缺={c.get('internalGap', '')} 底线={c.get('bottomLine', '')}"
            )
        for c in selected_tier2:
            char_lines.append(
                f"- {c.get('name', '?')}({c.get('storyRole', '')})：{c.get('primaryFunction', '') or c.get('externalGoal', '')}"
            )

        chars_text = _truncate_to_tokens("核心与活跃角色：\n" + "\n".join(char_lines), 550)
        chars_tokens = _est_tokens(chars_text)
        blocks.append(
            ContextBlock(
                id="characters",
                group="characters",
                priority=3,
                required=False,
                text=chars_text,
                est_tokens=chars_tokens,
            )
        )

        # Build effective character_states block for selected characters (and any deceased characters)
        selected_ids = [str(c.get("id") or "") for c in selected_chars]
        state_lines: list[str] = []
        for cid in selected_ids:
            st = state_by_char_id.get(cid)
            if not st:
                continue
            cname = st.get("name") or next((c.get("name") for c in selected_chars if c.get("id") == cid), cid)
            parts: list[str] = []
            if st.get("currentIdentity"):
                parts.append(f"身份={st['currentIdentity']}")
            if st.get("currentGoal"):
                parts.append(f"目标={st['currentGoal']}")
            if st.get("currentLocation"):
                parts.append(f"位置={st['currentLocation']}")
            if st.get("currentStatus"):
                parts.append(f"状态={st['currentStatus']}")
            if st.get("currentResource"):
                parts.append(f"资源={st['currentResource']}")
            if st.get("currentPublicImage"):
                parts.append(f"公众形象={st['currentPublicImage']}")
            if st.get("currentRelationshipChange"):
                parts.append(f"关系变化={st['currentRelationshipChange']}")
            if st.get("currentSecret"):
                parts.append(f"秘密={st['currentSecret']}")
            if st.get("isDeceased"):
                parts.append("[已死亡/退场 · 严禁复活串场，除非写明确回忆/闪回]")
            if parts:
                src_ch = st.get("lastUpdatedChapterOrder")
                src_tag = f"（截至第{src_ch}章）" if src_ch else ""
                state_lines.append(f"- {cname}{src_tag}：" + "；".join(parts))

        if state_lines:
            states_budget = max(300, 1100 - chars_tokens)
            states_text = _truncate_to_tokens("前章角色有效状态快照：\n" + "\n".join(state_lines), states_budget)
            blocks.append(
                ContextBlock(
                    id="character_states",
                    group="characters",
                    priority=3,
                    required=False,
                    text=states_text,
                    est_tokens=_est_tokens(states_text),
                )
            )

    # ── P3: recent_summaries (<= 600 tokens, strictly chapter_order < target_order, 3~5 chapters, AC-06) ──
    if recent_5_sums:
        def _fmt_sums(sum_list: list[dict[str, Any]]) -> str:
            lines: list[str] = []
            for s in sum_list:
                ch_ord = s.get("chapter_order", "?")
                summary_str = str(s.get("summary") or "").strip()[:180]
                ev = s.get("key_events") or []
                ev_str = f"（关键：{'；'.join(str(x) for x in ev[:2])}）" if ev else ""
                lines.append(f"- 第{ch_ord}章：{summary_str}{ev_str}")
            return "近章摘要：\n" + "\n".join(lines)

        sums_to_use = recent_5_sums if token_budget >= 5000 else recent_5_sums[-3:]
        sums_text = _truncate_to_tokens(_fmt_sums(sums_to_use), 600)
        blocks.append(
            ContextBlock(
                id="recent_summaries",
                group="memory",
                priority=3,
                required=False,
                text=sums_text,
                est_tokens=_est_tokens(sums_text),
            )
        )

    # ── P4: lore_recall (<= 600 tokens, Top-5, B-01 dual-path direct + FTS5, AC-04, P2-04 body-tail fallback) ──
    lore_query = effective_scene_query.strip()
    if not lore_query and target_chapter is not None:
        title_part = str(target_chapter.title or "").strip()
        tail_part = str(getattr(target_chapter, "content", "") or "").strip()[-400:]
        lore_query = "\n".join(part for part in (title_part, tail_part) if part)

    recalled_lore: list[dict[str, Any]] = []
    if lore_query:
        try:
            recalled_lore = workspace.search_lore_entries(project_id, query=lore_query, limit=8)
        except Exception:
            recalled_lore = []

    # Prioritize non-core recalled entries, or keep direct-hit entries up to Top-5
    non_core_hits = [e for e in recalled_lore if str(e.get("id") or "") not in core_lore_ids]
    picked_lore = (non_core_hits + [e for e in recalled_lore if str(e.get("id") or "") in core_lore_ids])[:5]
    if picked_lore:
        lore_hits_count = len(picked_lore)
        lore_lines: list[str] = []
        for entry in picked_lore:
            aliases = entry.get("aliases") or []
            alias_tag = f"（别名：{'/'.join(aliases[:3])}）" if aliases else ""
            summary = str(entry.get("summary") or "").strip()
            detail = str(entry.get("detail") or "").strip()
            body = f"{summary} {detail}".strip()[:220]
            lore_lines.append(f"- [{entry.get('category', 'other')}] {entry.get('name', '')}{alias_tag}：{body}")
        lore_text = _truncate_to_tokens("场景相关世界词条：\n" + "\n".join(lore_lines), 600)
        blocks.append(
            ContextBlock(
                id="lore_recall",
                group="lore",
                priority=4,
                required=False,
                text=lore_text,
                est_tokens=_est_tokens(lore_text),
            )
        )
    elif world_assets and lore_query:
        # Fallback when lore_entries table is empty: paragraph-level keyword match on long worldbuilding
        q_tokens = [t.lower() for t in _QUERY_TOKEN_RE.findall(lore_query)]
        if q_tokens:
            scored_paras: list[tuple[int, str]] = []
            for wa in world_assets:
                for para in re.split(r"\n+", wa.content or ""):
                    p = para.strip()
                    if len(p) < 8:
                        continue
                    p_low = p.lower()
                    score = sum(1 for tok in q_tokens if tok in p_low)
                    if score > 0:
                        scored_paras.append((score, p))
            scored_paras.sort(key=lambda pair: -pair[0])
            if scored_paras:
                top_paras = [p for _, p in scored_paras[:3]]
                lore_hits_count = len(top_paras)
                fallback_lore = _truncate_to_tokens("相关世界观细则：\n" + "\n".join(f"- {p}" for p in top_paras), 600)
                blocks.append(
                    ContextBlock(
                        id="lore_recall",
                        group="lore",
                        priority=4,
                        required=False,
                        text=fallback_lore,
                        est_tokens=_est_tokens(fallback_lore),
                    )
                )

    # ── P4: active_foreshadows (<= 450 tokens, max 10, overdue first, B-03 / AC-07) ──
    try:
        foreshadows = workspace.list_foreshadows(project_id)
    except Exception:
        foreshadows = []
    active_fs = [
        item for item in foreshadows
        if str(item.get("status") or "") in ("planted", "advancing")
    ]
    if active_fs:
        ch_order_map = {ch.id: ch.chapter_order for ch in chapters}

        def _fs_sort_key(item: dict[str, Any]) -> tuple[int, int, int]:
            target_cid = item.get("targetResolveChapterId")
            resolve_ord = ch_order_map.get(target_cid) if target_cid else None
            sort_ord = int(item.get("sortOrder") or 0)
            if target_order is not None and resolve_ord is not None:
                if target_order > resolve_ord:
                    return (0, resolve_ord, sort_ord)  # 逾期置顶
                if 0 <= resolve_ord - target_order <= 5:
                    return (1, resolve_ord, sort_ord)  # 临近 5 章回收
                return (2, resolve_ord, sort_ord)
            return (3, 999999, sort_ord)

        active_fs.sort(key=_fs_sort_key)
        fs_lines: list[str] = []
        for item in active_fs[:10]:
            target_cid = item.get("targetResolveChapterId")
            planted_cid = item.get("plantedChapterId")
            resolve_ord = ch_order_map.get(target_cid) if target_cid else None
            planted_ord = ch_order_map.get(planted_cid) if planted_cid else None
            badges: list[str] = []
            if target_order is not None and resolve_ord is not None:
                if target_order > resolve_ord:
                    badges.append("[已逾期]")
                elif 0 <= resolve_ord - target_order <= 5:
                    badges.append("[临近回收]")
            if target_order is not None and planted_ord is not None and target_order >= planted_ord:
                badges.append(f"(已埋设{target_order - planted_ord}章)")
            badge_str = (" ".join(badges) + " ") if badges else ""
            code = str(item.get("code") or "").strip()
            code_prefix = f"{code} " if code else ""
            resolve_hint = f"计划第{resolve_ord}章回收" if resolve_ord is not None else "待定回收章"
            fs_lines.append(
                f"- {badge_str}{code_prefix}{item.get('title', '?')}({item.get('status', '')})："
                f"表层={item.get('surfaceTrace', '')}；真实指向={item.get('truePointer', '')}；{resolve_hint}"
            )
        fs_text = _truncate_to_tokens("活跃伏笔（请留意推进与逾期回收）：\n" + "\n".join(fs_lines), 450)
        blocks.append(
            ContextBlock(
                id="active_foreshadows",
                group="tracking",
                priority=4,
                required=False,
                text=fs_text,
                est_tokens=_est_tokens(fs_text),
            )
        )

    # ── P5: volume_outline + timeline_recent (combined <= 500 tokens) ──────
    p5_used = 0
    target_volume_id = getattr(target_chapter, "volume_id", None) if target_chapter else None
    if target_volume_id:
        try:
            volumes = workspace.list_volumes(project_id)
        except Exception:
            volumes = []
        volume = next((v for v in volumes if v.get("id") == target_volume_id), None)
        if volume:
            vt_raw = (
                f"当前卷纲《{volume.get('title', '')}》：\n"
                f"卷功能：{volume.get('volumeFunction', '')}\n"
                f"卷目标：{volume.get('volumeGoal', '')}\n"
                f"卷阻碍：{volume.get('volumeObstacle', '')}\n"
                f"高潮兑现：{volume.get('climaxPayoff', '')}\n"
                f"卷末变化：{volume.get('volumeEndChange', '')}"
            )
            vt = _truncate_to_tokens(vt_raw, 250)
            p5_used = _est_tokens(vt)
            blocks.append(
                ContextBlock(
                    id="volume_outline",
                    group="outline",
                    priority=5,
                    required=False,
                    text=vt,
                    est_tokens=p5_used,
                )
            )

    try:
        tl_events = workspace.list_timeline_events(project_id, chapter_order_max=target_order)
    except Exception:
        tl_events = []
    if tl_events:
        recent_tl = tl_events[-8:]
        tl_lines: list[str] = []
        for ev in recent_tl:
            st_label = f"[{ev.get('storyTime')}] " if ev.get("storyTime") else ""
            ch_label = f"(第{ev.get('chapterOrder')}章) " if ev.get("chapterOrder") is not None else "(背景史) "
            impact = f" → 后果：{ev.get('impact')}" if ev.get("impact") else ""
            tl_lines.append(f"- {st_label}{ch_label}{ev.get('title', '')}：{ev.get('description', '')}{impact}")
        tl_budget = max(150, 500 - p5_used)
        tl_text = _truncate_to_tokens("近期时间线事件：\n" + "\n".join(tl_lines), tl_budget)
        blocks.append(
            ContextBlock(
                id="timeline_recent",
                group="tracking",
                priority=5,
                required=False,
                text=tl_text,
                est_tokens=_est_tokens(tl_text),
            )
        )

    # Optional phase execution reference (low priority P5 so it never crowds out P0-P4)
    if current_phase:
        try:
            phase_ref = load_phase_refs(current_phase, max_chars=600)
            if phase_ref:
                pr_text = _truncate_to_tokens(phase_ref, 450)
                blocks.append(
                    ContextBlock(
                        id="phase_execution",
                        group="phase",
                        priority=5,
                        required=False,
                        text=pr_text,
                        est_tokens=_est_tokens(pr_text),
                    )
                )
        except Exception:
            pass

    # ── Token 预算裁剪：required 必保（author_notes 永不裁剪），非 required 按 P0→P5 顺序保高优 ──
    indexed_blocks = list(enumerate(blocks))
    indexed_blocks.sort(key=lambda pair: (0 if pair[1].required else 1, pair[1].priority, pair[0]))

    kept_indexed: list[tuple[int, ContextBlock]] = []
    used = 0
    dropped: list[str] = []
    for orig_idx, blk in indexed_blocks:
        if blk.required:
            kept_indexed.append((orig_idx, blk))
            used += blk.est_tokens
        elif used + blk.est_tokens <= token_budget:
            kept_indexed.append((orig_idx, blk))
            used += blk.est_tokens
        else:
            dropped.append(blk.id)

    kept_indexed.sort(key=lambda pair: (pair[1].priority, pair[0]))
    kept = [blk for _, blk in kept_indexed]
    author_notes_kept = (not author_notes_present) or any(b.id == "author_notes" for b in kept)

    logger.info(
        "context_v2_assembled token_budget=%d token_estimate=%d dropped_count=%d lore_hits=%d char_count=%d author_notes_kept=%s",
        token_budget,
        used,
        len(dropped),
        lore_hits_count,
        selected_char_count,
        str(author_notes_kept).lower(),
    )
    return ContextAssembly(
        blocks=kept,
        text="\n\n".join(b.text for b in kept if b.text),
        token_estimate=used,
        dropped=dropped,
    )
