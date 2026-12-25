"""章节摘要服务（里程碑 3 L4 滚动记忆）。

把章节正文压缩为结构化摘要（summary / keyEvents / charactersPresent /
foreshadowingProgress / characterStateChanges），存入 chapter_summaries 表，
供后续创作装配时替代全文，控制长篇上下文长度。

- 非 stub 模式下未配置 API Key 时显式端点抛 LlmNotConfiguredError（HTTP 400）。
- 后台异步提取路径使用 summarize_via_llm_only，严禁降级规则覆写已有摘要。
"""
from __future__ import annotations

import hashlib
import logging

from ..llm import BaseLLMClient, LlmError, require_llm_configured
from ..llm.prompts import extract_json, summarize_chapter_messages

logger = logging.getLogger(__name__)


def compute_content_hash(text: str) -> str:
    """Compute SHA-256 hex digest of chapter content for memory-sync arbitration."""
    return hashlib.sha256((text or "").encode("utf-8")).hexdigest()


class ChapterSummarizer:
    """章节摘要器（L4 滚动记忆）：把章节正文压缩为结构化摘要，供装配时替代全文。"""

    def __init__(self, workspace, llm: BaseLLMClient | None = None) -> None:
        self.workspace = workspace
        self._llm = llm

    def _recent_summaries_text(self, project_id: str) -> str:
        try:
            sums = self.workspace.list_chapter_summaries(project_id)
            return "\n".join(f"- {s['summary']}" for s in sums[-2:])
        except Exception:
            logger.warning(
                "Failed to load recent chapter summaries for project_id=%s",
                project_id,
                exc_info=True,
            )
            return ""

    def summarize_and_save(
        self,
        chapter_id: str,
        project_id: str,
        chapter_title: str,
        chapter_text: str,
        *,
        source: str = "manual",
        require_llm: bool = True,
    ) -> dict:
        """生成摘要并存库。返回摘要 dict。

        流程：校验 LLM 配置 → 取最近 2 章摘要做衔接参考 → LLM 摘要 → stub/异常降级 → 入库。
        """
        if require_llm:
            require_llm_configured(self._llm)

        recent = self._recent_summaries_text(project_id)
        result = self._summarize_via_llm(chapter_title, chapter_text, recent)
        if result is None:
            result = self._rule_fallback(chapter_text)

        content_hash = compute_content_hash(chapter_text)
        try:
            self.workspace.save_chapter_summary(
                chapter_id,
                project_id,
                result["summary"],
                result.get("keyEvents", []) or result.get("key_events", []),
                result.get("charactersPresent", []) or result.get("characters_present", []),
                result.get("foreshadowingProgress", []) or result.get("foreshadowing_progress", []),
                len(chapter_text),
                source=source,
                content_hash=content_hash,
            )
        except Exception:
            logger.warning(
                "Failed to persist chapter summary project_id=%s chapter_id=%s",
                project_id,
                chapter_id,
                exc_info=True,
            )
        return result

    def summarize_via_llm_only(
        self,
        project_id: str,
        chapter_title: str,
        chapter_text: str,
    ) -> dict | None:
        """仅调用真实 LLM 生成摘要（供后台异步记忆队列使用），严禁规则降级。

        - 若未配置 LLM 或为 stub，直接返回 None（或由上层处理 LlmNotConfiguredError）。
        - 若模型调用失败或输出无法解析/summary 为空，记录 warning 并返回 None。
        """
        if self._llm is None or getattr(self._llm, "is_stub", False) or not getattr(self._llm, "is_real", False):
            return None
        recent = self._recent_summaries_text(project_id)
        return self._summarize_via_llm(chapter_title, chapter_text, recent)

    def _summarize_via_llm(self, title: str, text: str, recent: str) -> dict | None:
        """调用 LLM 生成摘要。stub/异常/解析失败时返回 None，LlmError 向上透传。"""
        if self._llm is None or not getattr(self._llm, "is_real", False):
            return None
        try:
            resp = self._llm.chat(
                summarize_chapter_messages(title, text, recent),
                temperature=0.3,
            )
            data = extract_json(resp.text)
            if isinstance(data, dict) and str(data.get("summary") or "").strip():
                return {
                    "summary": str(data["summary"]).strip(),
                    "keyEvents": list(data.get("keyEvents") or []),
                    "charactersPresent": list(data.get("charactersPresent") or []),
                    "foreshadowingProgress": list(data.get("foreshadowingProgress") or []),
                    "characterStateChanges": list(data.get("characterStateChanges") or []),
                }
            logger.warning("Chapter summary LLM output missing valid summary JSON for title=%s", title)
        except LlmError:
            raise
        except Exception:
            logger.warning("Chapter summary LLM call failed for title=%s", title, exc_info=True)
        return None

    @staticmethod
    def _rule_fallback(text: str) -> dict:
        """降级（仅限 stub 或显式手动调用异常兜底）：取正文前 150 字作为摘要。"""
        snippet = (text or "")[:150].replace("\n", " ").strip()
        return {
            "summary": snippet,
            "keyEvents": [],
            "charactersPresent": [],
            "foreshadowingProgress": [],
            "characterStateChanges": [],
        }
