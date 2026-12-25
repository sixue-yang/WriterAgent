"""一致性检查器（里程碑 4）。

对比章节正文 vs 设定 / 角色 / 未回收伏笔，产出 Issue 列表。
- LLM 可用：调用真实模型做连续性审校（temperature 0.2）。
- LLM 不可用：走规则降级（当前返回空列表，避免误报）。
"""
from __future__ import annotations

import logging

from ..knowledge.store import Issue
from ..llm import BaseLLMClient, LlmError, require_llm_configured
from ..llm.prompts import extract_json, verify_chapter_messages

logger = logging.getLogger(__name__)


class ConsistencyVerifier:
    """一致性检查器：对比章节正文 vs 设定/角色/伏笔，产出 Issue 列表。"""

    def __init__(self, workspace, llm: BaseLLMClient | None = None) -> None:
        self.workspace = workspace
        self._llm = llm

    def verify_chapter(self, project_id: str, chapter_id: str) -> list[Issue]:
        """对给定章节做一致性检查。章节不存在直接返回 error Issue。"""
        try:
            chapter = self.workspace.get_chapter(project_id, chapter_id)
        except Exception:
            return [Issue(severity="error", message="章节不存在")]

        assets = self.workspace.list_story_assets(project_id)

        def by(t: str) -> str:
            return "\n".join(
                f"- {a.title}：{a.content}" for a in assets if a.type == t
            )

        unresolved = self.workspace.list_unresolved_foreshadowing(project_id)
        unresolved_text = (
            "\n".join(f"- {u['description']}" for u in unresolved) or "（无）"
        )

        require_llm_configured(self._llm)

        if self._llm is None or not getattr(self._llm, "is_real", False):
            # P2-2：LLM 不可用时返回明确的 info Issue，让用户知道是降级态，
            # 而非空列表（空列表会让人误以为完美一致）。
            return [Issue(severity="info", message="LLM 不可用，未执行真实一致性检查")]

        try:
            resp = self._llm.chat(
                verify_chapter_messages(
                    by("story_core"),
                    by("worldbuilding"),
                    by("character"),
                    unresolved_text,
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
