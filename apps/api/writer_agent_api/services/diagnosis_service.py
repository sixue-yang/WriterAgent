from __future__ import annotations

import logging
import re
import uuid

from ..llm import BaseLLMClient, LlmError, require_llm_configured
from ..llm.prompts import diagnose_messages, extract_json
from ..schemas import DiagnoseRequest, DiagnoseResponse, ParagraphDiagnosis
from .material_library_service import PROBLEM_TO_CATEGORIES, expand_material_categories

logger = logging.getLogger(__name__)


ABSTRACT_WORDS = ["非常", "复杂", "压抑", "害怕", "震惊", "难过", "愤怒", "不好的预感", "气氛", "内心"]
ACTION_WORDS = ["看", "走", "站", "伸", "退", "抓", "按", "抬", "低", "停", "碰"]
# S-04: 兼容双引号 “”、直角引号 「」『』 与破折号对话 ——
DIALOGUE_MARKS = ["“", "”", "「", "」", "『", "』", "——", "：", ":"]
ENV_WORDS = ["风", "雨", "雾", "光", "声", "门", "窗", "桌", "墙", "街", "夜", "灯"]


def _contains_any(text: str, words: list[str]) -> bool:
    return any(word in text for word in words)


class DiagnosisService:
    """正文诊断服务。

    优先用 LLM 做结构化诊断；LLM 不可用或解析失败时降级为规则版（保留原逻辑）。
    输出 schema（DiagnoseResponse）与历史完全一致，前端契约不变。
    """

    def __init__(self, llm: BaseLLMClient | None = None) -> None:
        self._llm = llm

    def diagnose(self, request: DiagnoseRequest) -> DiagnoseResponse:
        require_llm_configured(self._llm)
        text = request.source_text.strip()
        paragraphs = [p.strip() for p in re.split(r"\n{2,}", text) if p.strip()] or [text]
        results: list[ParagraphDiagnosis] = []
        for index, paragraph in enumerate(paragraphs, start=1):
            paragraph_id = (
                request.paragraph_ids[index - 1]
                if index - 1 < len(request.paragraph_ids)
                else f"p{index}"
            )
            results.append(self._diagnose_paragraph(paragraph, request.user_goal, paragraph_id))
        return DiagnoseResponse(diagnosisId=f"diag-{uuid.uuid4().hex[:12]}", paragraphs=results)

    def _diagnose_paragraph(
        self, paragraph: str, user_goal: str, paragraph_id: str
    ) -> ParagraphDiagnosis:
        if self._llm is not None and getattr(self._llm, "is_real", False):
            try:
                via_llm = self._diagnose_via_llm(paragraph, user_goal, paragraph_id)
                if via_llm is not None:
                    return via_llm
            except LlmError:
                raise
            except Exception:
                logger.warning(
                    "Diagnosis LLM call failed for paragraph_id=%s; falling back to rule diagnosis",
                    paragraph_id,
                    exc_info=True,
                )
        return self._diagnose_via_rule(paragraph, user_goal, paragraph_id)

    def _diagnose_via_llm(
        self, paragraph: str, user_goal: str, paragraph_id: str
    ) -> ParagraphDiagnosis | None:
        resp = self._llm.chat(
            diagnose_messages(paragraph, user_goal), temperature=0.2
        )
        data = extract_json(resp.text)
        if not isinstance(data, dict):
            return None
        raw_problems = data.get("problems") or []
        problems = [str(p) for p in raw_problems if isinstance(p, str)]
        categories: list[str] = []
        for p in problems:
            for c in PROBLEM_TO_CATEGORIES.get(p, []):
                if c not in categories:
                    categories.append(c)
        if not categories:
            categories = ["动作描写", "心理描写"]
        for c in sorted(expand_material_categories(categories)):
            if c not in categories:
                categories.append(c)
        return ParagraphDiagnosis(
            paragraphId=paragraph_id,
            scene=self._str_or(data.get("scene"), self._scene(paragraph)),
            function=self._str_or(data.get("function"), self._function(paragraph)),
            emotion=self._str_or(data.get("emotion"), self._emotion(paragraph)),
            pacing=self._str_or(data.get("pacing"), self._pacing(paragraph)),
            problems=problems,
            needCategories=categories,
            needTypes=["word", "sentence", "paragraph-template"],
            materialQuery=self._str_or(
                data.get("materialQuery"), self._query(paragraph, problems, categories)
            ),
            rewriteGoal=self._str_or(
                data.get("rewriteGoal"), self._rewrite_goal(problems)
            ),
        )

    @staticmethod
    def _str_or(value, fallback: str) -> str:
        s = str(value or "").strip()
        return s or fallback

    def _diagnose_via_rule(
        self, paragraph: str, user_goal: str, paragraph_id: str
    ) -> ParagraphDiagnosis:
        problems = self._detect_problems(paragraph, user_goal)
        categories: list[str] = []
        for problem in problems:
            for category in PROBLEM_TO_CATEGORIES.get(problem, []):
                if category not in categories:
                    categories.append(category)
        if not categories:
            categories = ["动作描写", "心理描写"]
        for c in sorted(expand_material_categories(categories)):
            if c not in categories:
                categories.append(c)
        return ParagraphDiagnosis(
            paragraphId=paragraph_id,
            scene=self._scene(paragraph),
            function=self._function(paragraph),
            emotion=self._emotion(paragraph),
            pacing=self._pacing(paragraph),
            problems=problems,
            needCategories=categories,
            needTypes=["word", "sentence", "paragraph-template"],
            materialQuery=self._query(paragraph, problems, categories),
            rewriteGoal=self._rewrite_goal(problems),
        )

    def _detect_problems(self, text: str, user_goal: str) -> list[str]:
        problems: list[str] = []
        if _contains_any(text, ABSTRACT_WORDS):
            problems.extend(["AI味重", "情绪直白"])
        if len(re.findall(r"[，。；,.]", text)) < 2 and len(text) > 40:
            problems.append("节奏平")
        if not _contains_any(text, ACTION_WORDS) and len(text) > 30:
            problems.append("动作单薄")
        if not _contains_any(text, ENV_WORDS) and len(text) > 30:
            problems.append("场景空")
        if any(mark in text for mark in DIALOGUE_MARKS) and not _contains_any(text, ACTION_WORDS):
            problems.append("对话干")
        if "突然" in text or "然后" in text:
            problems.append("转折生硬")
        if "爽" in user_goal or "冲击" in user_goal:
            problems.append("爽点不足")
        if not problems:
            problems.append("AI味重")
        deduped: list[str] = []
        for problem in problems:
            if problem not in deduped:
                deduped.append(problem)
        return deduped[:4]

    def _scene(self, text: str) -> str:
        if any(mark in text for mark in DIALOGUE_MARKS):
            return "对话"
        if any(word in text for word in ["打", "杀", "冲", "撞", "攻击"]):
            return "战斗"
        if any(word in text for word in ["发现", "纸条", "日期", "秘密", "异常"]):
            return "揭秘"
        return "日常"

    def _function(self, text: str) -> str:
        if any(word in text for word in ["没想到", "竟然", "一模一样", "异常"]):
            return "反转"
        if any(word in text for word in ["可能", "如果", "因为"]):
            return "解释"
        return "推进"

    def _emotion(self, text: str) -> str:
        if any(word in text for word in ["震惊", "没想到", "一模一样"]):
            return "震惊"
        if any(word in text for word in ["害怕", "失去", "不好的预感"]):
            return "紧张"
        if any(word in text for word in ["压抑", "雾"]):
            return "压迫"
        return "克制"

    def _pacing(self, text: str) -> str:
        if len(text) < 40:
            return "快"
        if len(text) > 120:
            return "慢"
        return "中"

    def _query(self, text: str, problems: list[str], categories: list[str]) -> str:
        return "；".join([
            f"正文问题：{'、'.join(problems)}",
            f"需要素材：{'、'.join(categories)}",
            f"原文关键词：{text[:80]}",
        ])

    def _rewrite_goal(self, problems: list[str]) -> str:
        goals = []
        if "情绪直白" in problems:
            goals.append("用动作、神态和环境细节承载情绪")
        if "动作单薄" in problems:
            goals.append("补充连续动作和人物反应")
        if "场景空" in problems:
            goals.append("加入空间、光线、声音或物件锚点")
        if "爽点不足" in problems:
            goals.append("用反差和旁观者反应放大冲击")
        return "；".join(goals or ["降低模板感，让表达更具体"])
