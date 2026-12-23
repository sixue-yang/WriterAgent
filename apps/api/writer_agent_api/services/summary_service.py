"""章节摘要服务（里程碑 3 L4 滚动记忆）。

把章节正文压缩为结构化摘要（summary / keyEvents / charactersPresent /
foreshadowingProgress），存入 chapter_summaries 表，供后续创作装配时替代全文，
控制长篇上下文长度。

- LLM 可用：调用真实模型，温度 0.3。
- LLM 不可用 / 解析失败：规则降级，取正文前 150 字作为 summary。
"""
from __future__ import annotations

from ..llm import BaseLLMClient
from ..llm.prompts import extract_json, summarize_chapter_messages


class ChapterSummarizer:
    """章节摘要器（L4 滚动记忆）：把章节正文压缩为结构化摘要，供装配时替代全文。"""

    def __init__(self, workspace, llm: BaseLLMClient | None = None) -> None:
        self.workspace = workspace
        self._llm = llm

    def summarize_and_save(
        self,
        chapter_id: str,
        project_id: str,
        chapter_title: str,
        chapter_text: str,
    ) -> dict:
        """生成摘要并存库。返回摘要 dict。

        流程：取最近 2 章摘要做衔接参考 → LLM 摘要 → 解析失败则规则降级 → 入库。
        """
        # 取最近 2 章摘要做衔接参考
        recent = ""
        try:
            sums = self.workspace.list_chapter_summaries(project_id)
            recent = "\n".join(f"- {s['summary']}" for s in sums[-2:])
        except Exception:
            pass

        result = self._summarize_via_llm(chapter_title, chapter_text, recent)
        if result is None:
            result = self._rule_fallback(chapter_text)

        try:
            self.workspace.save_chapter_summary(
                chapter_id,
                project_id,
                result["summary"],
                result.get("keyEvents", []) or result.get("key_events", []),
                result.get("charactersPresent", []) or result.get("characters_present", []),
                result.get("foreshadowingProgress", []) or result.get("foreshadowing_progress", []),
                len(chapter_text),
            )
        except Exception:
            pass
        return result

    def _summarize_via_llm(self, title: str, text: str, recent: str) -> dict | None:
        """调用 LLM 生成摘要。stub/异常/解析失败时返回 None 触发降级。"""
        if self._llm is None or not getattr(self._llm, "is_real", False):
            return None
        try:
            resp = self._llm.chat(
                summarize_chapter_messages(title, text, recent),
                temperature=0.3,
            )
            data = extract_json(resp.text)
            if isinstance(data, dict) and data.get("summary"):
                # 统一字段名为下划线风格（写库时再转 camel，这里只做归一）
                return {
                    "summary": str(data["summary"]),
                    "keyEvents": list(data.get("keyEvents") or []),
                    "charactersPresent": list(data.get("charactersPresent") or []),
                    "foreshadowingProgress": list(data.get("foreshadowingProgress") or []),
                    "characterStateChanges": list(data.get("characterStateChanges") or []),
                }
        except Exception:
            pass
        return None

    @staticmethod
    def _rule_fallback(text: str) -> dict:
        """降级：取正文前 150 字作为摘要，其余字段为空。"""
        snippet = (text or "")[:150].replace("\n", " ").strip()
        return {
            "summary": snippet,
            "keyEvents": [],
            "charactersPresent": [],
            "foreshadowingProgress": [],
        }
