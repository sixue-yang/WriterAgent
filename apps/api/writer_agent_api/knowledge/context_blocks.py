"""P0.5 上下文装配 _build_context_blocks（v4 §4 P0.5）。

替代 RealKnowledgeStore.assemble_context 的旧数据源（story_assets flat），
改用 characters 表 + character_states + 创作宪法 block + 阶段执行 block。
token 预算 4000（中文 ~1.5 字/token），超预算按 priority 丢弃。
"""

from __future__ import annotations

from dataclasses import dataclass, field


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
                {"id": b.id, "group": b.group, "priority": b.priority,
                 "required": b.required, "est_tokens": b.est_tokens}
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
    token_budget: int = 4000,
    style_service=None,
    scene_query: str = "",
) -> ContextAssembly:
    """按优先级装配创作上下文 blocks。

    装配优先级（0=最高，数字越大越先丢弃）：
      0. constitution block（25 条摘要，required，~300 tokens）
      1. phase_execution（当前阶段执行规约，P0.7）
      2. story_core + worldbuilding（required）
      3. characters（characters 表，非 story_assets）
      4. 当前卷纲 + 当前章纲
      5. 当前章 character_states 快照
      6. 伏笔计划
      7. 近章摘要（最近 3 章）
      8. 前章结尾 200 字
    """

    # Lazy imports to avoid circular dependency at module level
    from ..llm.prompt_loader import load_phase_refs
    from ..llm.prompt_templates import CONSTITUTION_SUMMARY

    blocks: list[ContextBlock] = []

    # priority 0: constitution
    blocks.append(ContextBlock(
        id="constitution", group="constitution", priority=0, required=True,
        text=CONSTITUTION_SUMMARY, est_tokens=len(CONSTITUTION_SUMMARY) // 2,
    ))

    # priority 1: phase execution ref
    if current_phase:
        phase_ref = load_phase_refs(current_phase, max_chars=1200)
        if phase_ref:
            blocks.append(ContextBlock(
                id="phase_execution", group="phase", priority=1, required=False,
                text=phase_ref, est_tokens=len(phase_ref) // 2,
            ))

    # priority 2: story_core + worldbuilding
    try:
        assets = workspace.list_story_assets(project_id)
    except Exception:
        assets = []
    for a in assets:
        if a.type == "story_core":
            t = f"故事核：{a.title}\n{a.content}"
            blocks.append(ContextBlock(id="story_core", group="core", priority=2, required=True, text=t, est_tokens=len(t) // 2))
        elif a.type == "worldbuilding":
            t = f"世界观：{a.title}\n{a.content}"
            blocks.append(ContextBlock(id="worldbuilding", group="core", priority=2, required=True, text=t, est_tokens=len(t) // 2))

    # priority 3: characters from table
    try:
        chars = workspace.list_characters(project_id)
    except Exception:
        chars = []
    if chars:
        lines = [f"{c.get('name','?')}({c.get('storyRole','')}) 功能={c.get('primaryFunction','')} 外欲={c.get('externalGoal','')} 内缺={c.get('internalGap','')}" for c in chars[:8]]
        ct = "角色：\n" + "\n".join(lines)
        blocks.append(ContextBlock(id="characters", group="characters", priority=3, required=False, text=ct, est_tokens=len(ct) // 2))

    # priority 4: target volume/chapter outline
    effective_scene_query = (scene_query or "").strip()
    target_chapter = None
    if chapter_id:
        try:
            target_chapter = workspace.get_chapter(project_id, chapter_id)
        except Exception:
            target_chapter = None
        try:
            outline = workspace.get_chapter_outline(chapter_id)
        except Exception:
            outline = None
        if outline:
            scene_text = "；".join(str(item) for item in (outline.get("sceneSequence") or []))
            if not effective_scene_query:
                effective_scene_query = " ".join(
                    str(x) for x in (outline.get("chapterFunction", ""), outline.get("protagonistGoal", ""), scene_text) if x
                )
            participants = "、".join(str(item) for item in (outline.get("participants") or []))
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
                f"出场角色：{participants}"
            )
            blocks.append(ContextBlock(id="chapter_outline", group="outline", priority=4, required=True, text=ot, est_tokens=len(ot) // 2))
    try:
        volumes = workspace.list_volumes(project_id)
    except Exception:
        volumes = []
    target_volume_id = getattr(target_chapter, "volume_id", None) if target_chapter else None
    volume = next((item for item in volumes if item.get("id") == target_volume_id), None)
    if volume is None and volumes:
        volume = volumes[0]
    if volume:
        vt = (
            f"当前卷纲《{volume.get('title', '')}》：\n"
            f"卷功能：{volume.get('volumeFunction', '')}\n"
            f"卷目标：{volume.get('volumeGoal', '')}\n"
            f"卷阻碍：{volume.get('volumeObstacle', '')}\n"
            f"高潮兑现：{volume.get('climaxPayoff', '')}\n"
            f"卷末变化：{volume.get('volumeEndChange', '')}"
        )
        blocks.append(ContextBlock(id="volume_outline", group="outline", priority=4, required=False, text=vt, est_tokens=len(vt) // 2))

    # priority 5: character states for current chapter
    if chapter_id and chars:
        try:
            states = workspace.list_character_states_for_chapter(chapter_id)
            if states:
                sl = [f"{s.get('name',s.get('characterId','?'))[:20]}: goal={s.get('currentGoal','')[:40]} rel={s.get('relationshipChange','')[:40]} secret={s.get('secret','')[:40]}" for s in states[:6] if s.get('currentGoal') or s.get('relationshipChange')]
                if sl:
                    st = "角色状态快照：\n" + "\n".join(sl)
                    blocks.append(ContextBlock(id="character_states", group="characters", priority=5, required=False, text=st, est_tokens=len(st) // 2))
        except Exception:
            pass

    # priority 6: active foreshadow plans
    try:
        foreshadows = workspace.list_foreshadows(project_id)
    except Exception:
        foreshadows = []
    active_foreshadows = [item for item in foreshadows if item.get("status") not in ("resolved", "abandoned")]
    if active_foreshadows:
        lines = [
            f"{item.get('title', '?')}：表层={item.get('surfaceTrace', '')}；真实指向={item.get('truePointer', '')}；回收章={item.get('targetResolveChapterId', '')}"
            for item in active_foreshadows[:10]
        ]
        ft = "伏笔计划：\n" + "\n".join(lines)
        blocks.append(ContextBlock(id="foreshadows", group="tracking", priority=6, required=False, text=ft, est_tokens=len(ft) // 2))

    # priority 1: auto-injected Style Anchor (voice constitution + FTS5 micro-scene exemplars)
    if style_service is not None:
        try:
            style_block = style_service.build_style_injection_block(
                project_id,
                scene_query=effective_scene_query,
                limit=2,
            )
            if style_block and style_block.get("text"):
                blocks.append(ContextBlock(
                    id="style_anchor",
                    group="style",
                    priority=1,
                    required=True,
                    text=style_block["text"],
                    est_tokens=int(style_block.get("estTokens") or len(style_block["text"]) // 2),
                ))
        except Exception:
            pass

    # priority 7: recent summaries
    try:
        sums = workspace.list_chapter_summaries(project_id)
    except Exception:
        sums = []
    if sums:
        sl = [f"第{s.get('chapter_order','?')}章：{s.get('summary','')[:200]}" for s in sums[-3:]]
        st = "近章摘要：\n" + "\n".join(sl)
        blocks.append(ContextBlock(id="recent_summaries", group="memory", priority=7, required=False, text=st, est_tokens=len(st) // 2))

    # priority 8: previous chapter tail
    if chapter_id:
        try:
            chapters = workspace.list_chapters(project_id)
        except Exception:
            chapters = []
        for idx, ch in enumerate(chapters):
            if ch.id == chapter_id and idx > 0:
                prev = chapters[idx - 1]
                if prev.content:
                    tail = prev.content[-200:]
                    blocks.append(ContextBlock(id="previous_tail", group="memory", priority=8, required=False, text=f"前章《{prev.title}》结尾：\n{tail}", est_tokens=len(tail) // 2 + 10))
                break

    # legacy flat outline fallback
    for a in assets:
        if a.type == "outline":
            t = f"大纲：{a.content[:400]}"
            blocks.append(ContextBlock(id="outline", group="supplement", priority=8, required=False, text=t, est_tokens=len(t) // 2))
            break

    # token 预算裁剪：按 priority 升序 + required 优先
    blocks.sort(key=lambda b: (0 if b.required else 1, b.priority))
    kept: list[ContextBlock] = []
    used = 0
    dropped: list[str] = []
    for b in blocks:
        if b.required or used + b.est_tokens <= token_budget:
            kept.append(b)
            used += b.est_tokens
        else:
            dropped.append(b.id)

    kept.sort(key=lambda b: b.priority)
    return ContextAssembly(blocks=kept, text="\n\n".join(b.text for b in kept), token_estimate=used, dropped=dropped)
