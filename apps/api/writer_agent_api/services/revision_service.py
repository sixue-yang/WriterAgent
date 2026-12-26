from __future__ import annotations

import logging
from typing import Any

from ..llm import BaseLLMClient, LlmError, require_llm_configured
from ..llm.prompts import revise_messages
from ..schemas import ReviseRequest, ReviseResponse

logger = logging.getLogger(__name__)


class RevisionService:
    """正文修订服务。

    优先用 LLM 结合诊断结论与素材做真实改写；LLM 不可用或失败时降级为 mock 字符串替换。
    输出 schema（ReviseResponse）与历史一致，前端契约不变。
    """

    def __init__(self, llm: BaseLLMClient | None = None) -> None:
        self._llm = llm

    def revise(self, request: ReviseRequest) -> ReviseResponse:
        require_llm_configured(self._llm)
        source = request.source_text.strip()
        fusion = request.fusion_hints or {}
        hints = fusion.get("fusionHints") or fusion.get("fusion_hints") or []
        word_bank = fusion.get("wordBank") or fusion.get("word_bank") or {}
        used_material_ids = [
            item.get("id")
            for item in fusion.get("hits", [])
            if isinstance(item, dict) and item.get("id")
        ]

        revised = self._revise_via_llm(source, request.diagnosis, fusion)
        if revised is None:
            revised = self._mock_rewrite(source, hints, word_bank)
            return ReviseResponse(
                revisedText=revised,
                changeSummary=[
                    "LLM 不可用，已降级为 mock 字符串替换",
                    "保留原剧情事实，仅调整表达节奏",
                ],
                usedMaterialIds=used_material_ids[:12],
                riskWarnings=["当前为降级 mock 修订，尚未进行连续字相似度检查"],
            )
        return ReviseResponse(
            revisedText=revised,
            changeSummary=self._change_summary(fusion),
            usedMaterialIds=used_material_ids[:12],
            riskWarnings=["由 LLM 生成，发布前请人工复核连续字相似度"],
        )

    def _revise_via_llm(
        self, source: str, diagnosis: dict | None, fusion: dict[str, Any]
    ) -> str | None:
        if self._llm is None or not getattr(self._llm, "is_real", False):
            return None
        try:
            diagnosis_text = self._format_diagnosis(diagnosis)
            fusion_text = self._format_fusion(fusion)
            resp = self._llm.chat(
                revise_messages(source, diagnosis_text, fusion_text),
                temperature=0.7,
            )
            text = (resp.text or "").strip()
            if text.startswith("```"):
                text = text.strip("`").strip()
            return text or None
        except LlmError:
            raise
        except Exception:
            logger.warning("Revision LLM call failed; falling back to rule rewrite", exc_info=True)
            return None

    @staticmethod
    def _format_diagnosis(diagnosis: dict | None) -> str:
        if not diagnosis:
            return ""
        paragraphs = diagnosis.get("paragraphs") or []
        lines: list[str] = []
        for p in paragraphs:
            if not isinstance(p, dict):
                continue
            problems = "、".join(p.get("problems") or [])
            lines.append(f"- 问题：{problems}；修订目标：{p.get('rewriteGoal') or '降低 AI 味'}")
        return "\n".join(lines)

    @staticmethod
    def _format_fusion(fusion: dict[str, Any]) -> str:
        parts: list[str] = []
        hints = fusion.get("fusionHints") or fusion.get("fusion_hints") or []
        if hints:
            parts.append("融合方向：" + "；".join(hints[:4]))
        word_bank = fusion.get("wordBank") or fusion.get("word_bank") or {}
        if isinstance(word_bank, dict) and word_bank:
            wb = "，".join(
                f"{k}：{'、'.join(v[:6])}"
                for k, v in word_bank.items()
                if isinstance(v, list)
            )
            parts.append("词库：" + wb)
        patterns = fusion.get("sentencePatterns") or []
        if patterns:
            parts.append("句式参考：" + "；".join(patterns[:4]))
        hits = fusion.get("hits") or []
        if hits:
            ht = "；".join(
                f"[{h.get('category', '')}] {str(h.get('text', ''))[:40]}"
                for h in hits[:5]
                if isinstance(h, dict)
            )
            parts.append("命中素材：" + ht)
        return "\n".join(parts)

    @staticmethod
    def _change_summary(fusion: dict[str, Any]) -> list[str]:
        summary = ["由 LLM 依据诊断与素材重写，保留剧情事实"]
        hints = fusion.get("fusionHints") or fusion.get("fusion_hints") or []
        if hints:
            summary.append("参考素材融合方向：" + "；".join(hints[:2]))
        return summary

    def _mock_rewrite(self, source: str, hints: list[str], word_bank: dict) -> str:
        text = source
        text = text.replace("感觉事情变得非常复杂", "指尖停在半空，迟迟没有落下")
        text = text.replace("她很震惊，也很害怕", "她喉咙像被雾气堵住，连呼吸都慢了半拍")
        text = text.replace("心里有一种不好的预感", "目光在日期上停了很久，眉心一点点压低")
        text = text.replace("整个房间都显得很压抑", "窗缝里的雾贴着地面爬进来，连旧电台的杂音都低了下去")
        if text == source:
            prefix = ""
            if hints:
                prefix = "（融合方向：" + "；".join(hints[:2]) + "）\n"
            return prefix + source
        return text
