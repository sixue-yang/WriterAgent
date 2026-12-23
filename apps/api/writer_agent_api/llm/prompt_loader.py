"""Skill 提示词资源加载器（P0.7）。

按当前创作阶段加载对应的 execution reference，注入 chat_messages 的 system block，
让 LLM 获得该阶段的专业引导（顺序 / 必须输出 / 硬门槛）。

references 源自用户 skill novel-long-form-agent-v2，已复制到 ./skill_refs/。
阶段映射对齐 gate_service.PHASES（9 阶段）与 SKILL.md §1 阶段顺序。
"""

from __future__ import annotations

from pathlib import Path

SKILL_REFS_DIR = Path(__file__).parent / "skill_refs"

# 9 阶段 → 该阶段的 execution / self-check references（按优先级，execution 在前）。
# 与 gate_service.PHASES 顺序一致：
#   genre_positioning → story_core → worldbuilding → character → volume_outline
#   → chapter_outline → tracking → body → revision
PHASE_REFS: dict[str, list[str]] = {
    "genre_positioning": ["genre-prompts.md", "genre-outline-variants.md"],
    # 故事核无专门 execution：用 stage-gates 的 Phase 1 门槛 + 操作协议承载
    "story_core": ["stage-gates.md", "operating-protocol.md"],
    "worldbuilding": ["worldbuilding-execution.md", "worldbuilding-self-check.md"],
    "character": ["character-execution.md", "character-self-check.md"],
    "volume_outline": ["outline-execution.md", "outline-self-check.md"],
    "chapter_outline": [
        "chapter-outline-types.md",
        "chapter-outline-self-check.md",
        "opening-three-chapters.md",
    ],
    "tracking": ["foreshadow-execution.md", "foreshadow-self-check.md"],
    "body": ["draft-execution.md", "emotion-payoff.md", "draft-self-check.md"],
    "revision": ["revision-deslop.md", "draft-self-check.md"],
}

# 单阶段注入上限（字符）。约 1500–2000 tokens，避免 system block 失控。
DEFAULT_MAX_CHARS = 2400


def load_ref(name: str) -> str:
    """读取单个 reference 文件；不存在或读失败返回空串。"""
    path = SKILL_REFS_DIR / name
    if not path.is_file():
        return ""
    try:
        return path.read_text(encoding="utf-8")
    except Exception:
        return ""


def load_phase_refs(phase: str, max_chars: int = DEFAULT_MAX_CHARS) -> str:
    """拼接当前阶段的 execution references，截断到 max_chars。

    返回形如::

        【本阶段执行指引（worldbuilding）】
        --- worldbuilding-execution.md ---
        ...
        --- worldbuilding-self-check.md ---
        ...

    无匹配阶段或全部缺失时返回空串（调用方应跳过注入）。
    """
    refs = PHASE_REFS.get(phase)
    if not refs:
        return ""
    parts: list[str] = [f"【本阶段执行指引（{phase}）】"]
    budget = max_chars
    for name in refs:
        if budget <= 0:
            break
        body = load_ref(name).strip()
        if not body:
            continue
        if len(body) > budget:
            body = body[:budget].rstrip() + "\n…（截断）"
            parts.append(f"--- {name} ---\n{body}")
            break
        parts.append(f"--- {name} ---\n{body}")
        budget -= len(body) + len(name) + 10
    if len(parts) == 1:
        return ""
    return "\n\n".join(parts)
