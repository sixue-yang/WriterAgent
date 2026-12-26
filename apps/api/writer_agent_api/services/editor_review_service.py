"""Chief-editor four-dimension chapter review engine (v1.3 M3-3 / B-05 / Q4 / AC-14~AC-16).

- 3-tier chapter length gate: <100 chars -> 400 CHAPTER_TOO_SHORT_FOR_REVIEW;
  100..299 chars -> 0-LLM quick_preview; >=300 chars -> full 4D LLM review.
- Mandatory context: author_notes + active foreshadows + pre-N character states + outline + writing_params + chapterTag.
- Weighted score: ooc (25%), pacing_payoff (30%), density_bloat (25%), ending_hook (20%).
  Critical OOC hard-caps overallScore <= 65; regular chapters penalize fake ending hooks.
- Content drift guard: persists chapter_content_hash + 20-char targetExcerpt;
  polish_annotation raises 409 REVISION_CONFLICT if both hash and excerpt mismatch.
"""

from __future__ import annotations

import logging
import re
import uuid
from typing import Any

from ..llm import BaseLLMClient, LlmError, require_llm_configured
from ..llm.prompts import editor_review_messages, extract_json
from ..schemas import (
    DomainError,
    EditorReviewAnnotation,
    EditorReviewDimensionScore,
    EditorReviewGetResponse,
    EditorReviewQuickMetrics,
    EditorReviewResponse,
    EditorReviewRunResponse,
    FusionWorkflowRequest,
    PolishAnnotationResponse,
)
from .creation_service import ChapterLockedError
from .diff_service import RevisionConflictError, compute_text_hash, split_paragraphs
from .style_service import scan_prose_deterministic
from .workspace_service import (
    VALID_CHAPTER_PACING_ROLES,
    WorkspaceService,
    WritingParamsInvalidError,
)

logger = logging.getLogger(__name__)

MIN_REVIEW_CHARS = 100
FULL_REVIEW_MIN_CHARS = 300

_DIM_SPECS: dict[str, tuple[str, float]] = {
    "ooc": ("角色 OOC", 0.25),
    "pacing_payoff": ("爽点节奏", 0.30),
    "density_bloat": ("信息密度", 0.25),
    "ending_hook": ("追读钩子", 0.20),
}

_FAKE_HOOK_RE = re.compile(
    r"(发誓一定要变强|命运的齿轮|一切才刚刚开始|新的征程|真正的考验|他终于明白|她终于明白|终将成为)"
)
_REAL_HOOK_SIGNAL_RE = re.compile(
    r"[？?！!]|突然|门外|异响|纸条|倒计时|竟|却|消失|血|声音|不对劲|秘密|来人"
)


class ChapterTooShortForReviewError(DomainError):
    status_code: int = 400
    code: str = "CHAPTER_TOO_SHORT_FOR_REVIEW"

    def __init__(self, detail: str = "当前章节不足 100 字，先多写几段再请主编审稿吧。") -> None:
        super().__init__(detail)


class EditorReviewAnnotationNotFoundError(DomainError):
    status_code: int = 404
    code: str = "EDITOR_REVIEW_ANNOTATION_NOT_FOUND"

    def __init__(self, detail: str = "未找到对应的审稿批注，请刷新审稿单后重试。") -> None:
        super().__init__(detail)


def _count_non_ws(text: str | None) -> int:
    return len(re.sub(r"\s+", "", text or ""))


def _clamp_score(value: Any, fallback: int = 75) -> int:
    try:
        return max(0, min(100, int(round(float(value)))))
    except (TypeError, ValueError):
        return fallback


def _has_ending_hook_signal(content: str) -> bool:
    tail = (content or "").strip()[-300:]
    if not tail:
        return False
    if _FAKE_HOOK_RE.search(tail) and not _REAL_HOOK_SIGNAL_RE.search(tail):
        return False
    return bool(_REAL_HOOK_SIGNAL_RE.search(tail))


class EditorReviewService:
    """Four-dimension web-novel review engine with drift-safe annotation polishing."""

    def __init__(
        self,
        workspace: WorkspaceService,
        llm: BaseLLMClient | None = None,
        *,
        workflow_service: Any = None,
        diff_service: Any = None,
        style_service: Any = None,
        feature_flags: Any = None,
        stats_service: Any = None,
    ) -> None:
        self._ws = workspace
        self._llm = llm
        self._workflow = workflow_service
        self._diff = diff_service
        self._styles = style_service
        self._feature_flags = feature_flags
        self._stats = stats_service

    def compute_quick_metrics(self, project_id: str, chapter: Any) -> EditorReviewQuickMetrics:
        content = chapter.content or ""
        wc = _count_non_ws(content)
        target_words = 3000
        try:
            params = self._ws.get_writing_params(project_id, chapter.id)["effectiveParams"]
            target_words = int(params.get("targetWordsPerChapter") or 3000)
        except Exception:
            pass
        pct = round((wc / max(1, target_words)) * 100.0, 1)
        scan = scan_prose_deterministic(content)
        return EditorReviewQuickMetrics(
            wordCount=wc,
            targetWords=target_words,
            targetProgressPct=pct,
            deAiScore=int(scan.get("deAiScore") or 100),
            hasEndingHookSignal=_has_ending_hook_signal(content),
        )

    def get_latest_review(self, project_id: str, chapter_id: str) -> EditorReviewGetResponse:
        chapter = self._ws.get_chapter(project_id, chapter_id)
        rows = self._ws.list_editor_reviews(project_id, chapter_id, limit=2)
        quick = self.compute_quick_metrics(project_id, chapter)
        if not rows:
            return EditorReviewGetResponse(
                review=None,
                previousOverallScore=None,
                contentDrifted=False,
                quickMetrics=quick,
            )
        latest = EditorReviewResponse.model_validate(rows[0])
        prev_score = int(rows[1]["overallScore"]) if len(rows) >= 2 else None
        drifted = bool(
            latest.chapter_content_hash
            and latest.chapter_content_hash != compute_text_hash(chapter.content or "")
        )
        return EditorReviewGetResponse(
            review=latest,
            previousOverallScore=prev_score,
            contentDrifted=drifted,
            quickMetrics=quick,
        )

    def _build_review_context(self, project_id: str, chapter: Any) -> dict[str, str]:
        outline_text = ""
        try:
            outline = self._ws.get_chapter_outline(chapter.id, project_id=project_id)
            if outline:
                outline_text = (
                    f"功能={outline.get('chapterFunction', '')}；目标={outline.get('protagonistGoal', '')}；"
                    f"爽点={outline.get('payoffBeat', '')}；钩子={outline.get('chapterEndHook', '')}"
                )
        except Exception:
            pass

        char_lines: list[str] = []
        try:
            chars = self._ws.list_characters(project_id) or []
            states = self._ws.get_effective_character_states_before(
                project_id, target_chapter_order=getattr(chapter, "chapter_order", None)
            )
            st_map = {str(s.get("characterId") or ""): s for s in (states or [])}
            for ch in chars[:12]:
                cid = str(ch.get("id") or "")
                st = st_map.get(cid) or {}
                dead = " [已死亡/退场]" if st.get("isDeceased") else ""
                char_lines.append(
                    f"- {ch.get('name', '?')}({ch.get('storyRole', '')}){dead} "
                    f"底线={ch.get('bottomLine', '')} 状态={st.get('currentStatus', '')} 位置={st.get('currentLocation', '')}"
                )
        except Exception:
            pass

        note_lines: list[str] = []
        try:
            assets = self._ws.list_story_assets(project_id) or []
            for a in assets:
                if getattr(a, "type", "") == "note" and (a.content or "").strip():
                    note_lines.append(f"- {a.title}：{a.content.strip()}")
        except Exception:
            pass

        fs_lines: list[str] = []
        try:
            for fs in self._ws.list_foreshadows(project_id) or []:
                if str(fs.get("status") or "") in ("planted", "advancing"):
                    fs_lines.append(
                        f"- [{fs.get('status')}] {fs.get('code', '')} {fs.get('title', '')}："
                        f"{fs.get('surfaceTrace', '')} → {fs.get('truePointer', '')}"
                    )
        except Exception:
            pass

        wp_text = ""
        try:
            eff = self._ws.get_writing_params(project_id, chapter.id)["effectiveParams"]
            wp_text = (
                f"目标字数={eff.get('targetWordsPerChapter')}；视角={eff.get('povMode')}"
                f"({eff.get('povCharacterName') or '未指定'})；平台节奏={eff.get('platformPacing')}"
            )
        except Exception:
            pass

        return {
            "outline": outline_text,
            "characters": "\n".join(char_lines),
            "author_notes": "\n".join(note_lines),
            "foreshadows": "\n".join(fs_lines[:10]),
            "writing_params": wp_text,
        }

    def _resolve_chapter_tag(self, project_id: str, chapter_id: str, chapter_tag: str | None) -> str:
        if chapter_tag is not None and str(chapter_tag).strip():
            tag = str(chapter_tag).strip()
            if tag not in VALID_CHAPTER_PACING_ROLES:
                raise WritingParamsInvalidError(
                    f"章节定位标签无效：{tag}，仅支持 regular/transition/volume_finale/book_finale。"
                )
            return tag
        try:
            eff = self._ws.get_writing_params(project_id, chapter_id)["effectiveParams"]
            inherited = str(eff.get("chapterPacingRole") or "regular").strip()
            return inherited if inherited in VALID_CHAPTER_PACING_ROLES else "regular"
        except Exception:
            return "regular"

    def run_review(
        self,
        project_id: str,
        chapter_id: str,
        *,
        chapter_tag: str | None = None,
    ) -> EditorReviewRunResponse:
        if self._feature_flags is not None:
            self._feature_flags.require_enabled(
                "editorReviewEnabled",
                "主编审稿功能已在设置中关闭，如需使用请前往「功能开关与护栏」开启。",
            )
        chapter = self._ws.get_chapter(project_id, chapter_id)
        effective_tag = self._resolve_chapter_tag(project_id, chapter_id, chapter_tag)
        content = chapter.content or ""
        wc = _count_non_ws(content)
        if wc < MIN_REVIEW_CHARS:
            raise ChapterTooShortForReviewError()

        quick = self.compute_quick_metrics(project_id, chapter)
        prev_rows = self._ws.list_editor_reviews(project_id, chapter_id, limit=1)
        prev_score = int(prev_rows[0]["overallScore"]) if prev_rows else None

        # Tier 2 (100..299 chars): ZERO LLM calls, free 0-Token quick preview
        if wc < FULL_REVIEW_MIN_CHARS:
            return EditorReviewRunResponse(
                reviewMode="quick_preview",
                review=None,
                previousOverallScore=prev_score,
                quickMetrics=quick,
                hint="正文满 300 字后可开启主编四维深度审稿",
            )

        require_llm_configured(self._llm)
        paras = split_paragraphs(content) or [content.strip()]
        numbered = "\n".join(f"[{i}] {p}" for i, p in enumerate(paras, start=1))
        ctx = self._build_review_context(project_id, chapter)
        messages = editor_review_messages(
            chapter_title=chapter.title,
            numbered_paragraphs=numbered,
            chapter_outline_text=ctx["outline"],
            characters_text=ctx["characters"],
            author_notes_text=ctx["author_notes"],
            foreshadows_text=ctx["foreshadows"],
            writing_params_text=ctx["writing_params"],
            chapter_tag=effective_tag,
        )
        try:
            resp = self._llm.chat(messages, temperature=0.25, max_tokens=1800)  # type: ignore[union-attr]
            parsed = extract_json(resp.text)
        except LlmError:
            raise
        except Exception:
            logger.warning("Editor review LLM call failed", exc_info=True)
            parsed = None

        raw_data = parsed if isinstance(parsed, dict) else {}
        raw_dims = raw_data.get("dimensions") if isinstance(raw_data.get("dimensions"), dict) else {}
        dims_out: dict[str, dict[str, Any]] = {}
        weighted_sum = 0.0
        has_critical_ooc = False
        for key, (label, weight) in _DIM_SPECS.items():
            d_raw = raw_dims.get(key) if isinstance(raw_dims.get(key), dict) else {}
            score = _clamp_score(d_raw.get("score"), 72)
            crit_ooc = bool(d_raw.get("hasCriticalOoc")) if key == "ooc" else False
            fake_pen = bool(d_raw.get("fakeHookPenalized")) if key == "ending_hook" else False
            if key == "ending_hook" and effective_tag == "regular":
                tail = content.strip()[-300:]
                if _FAKE_HOOK_RE.search(tail) and not fake_pen:
                    score = max(0, score - 15)
                    fake_pen = True
            if crit_ooc:
                has_critical_ooc = True
            dim_obj = EditorReviewDimensionScore(
                score=score,
                label=label,
                weight=weight,
                comment=str(d_raw.get("comment") or "").strip()[:240],
                hasCriticalOoc=crit_ooc,
                fakeHookPenalized=fake_pen,
            )
            dims_out[key] = dim_obj.model_dump(by_alias=True)
            weighted_sum += score * weight

        anns_out: list[dict[str, Any]] = []
        raw_anns = raw_data.get("annotations") if isinstance(raw_data.get("annotations"), list) else []
        for idx, raw_a in enumerate(raw_anns[:12], start=1):
            if not isinstance(raw_a, dict):
                continue
            dim = str(raw_a.get("dimension") or "pacing_payoff").strip()
            if dim not in _DIM_SPECS:
                dim = "pacing_payoff"
            sev = str(raw_a.get("severity") or "warning").strip().lower()
            if sev not in ("critical", "warning", "tip"):
                sev = "warning"
            if dim == "ooc" and sev == "critical":
                has_critical_ooc = True
                if "ooc" in dims_out:
                    dims_out["ooc"]["hasCriticalOoc"] = True
            try:
                p_idx = int(raw_a.get("paragraphIndex") or 1)
            except (TypeError, ValueError):
                p_idx = 1
            p_idx = max(1, min(len(paras), p_idx))
            excerpt = paras[p_idx - 1][:20]
            ann = EditorReviewAnnotation(
                id=str(raw_a.get("id") or f"ann-{idx}-{uuid.uuid4().hex[:6]}"),
                dimension=dim,  # type: ignore[arg-type]
                severity=sev,  # type: ignore[arg-type]
                paragraphIndex=p_idx,
                targetExcerpt=excerpt,
                issueTitle=str(raw_a.get("issueTitle") or "待优化段落").strip()[:40],
                diagnosis=str(raw_a.get("diagnosis") or "").strip()[:300],
                actionableAdvice=str(raw_a.get("actionableAdvice") or "精简冗余并强化画面与张力").strip()[:300],
            )
            anns_out.append(ann.model_dump(by_alias=True))

        overall = max(0, min(100, round(weighted_sum)))
        if has_critical_ooc:
            overall = min(overall, 65)

        dims_to_save = dict(dims_out)
        dims_to_save["_meta"] = {"chapterTag": effective_tag}
        summary_text = str(raw_data.get("summary") or "已完成四维审稿，请查看逐段批注。").strip()[:360]
        saved = self._ws.save_editor_review(
            project_id=project_id,
            chapter_id=chapter_id,
            chapter_content_hash=compute_text_hash(content),
            overall_score=overall,
            dimensions=dims_to_save,
            summary=summary_text,
            annotations=anns_out,
            source="llm",
        )
        if self._stats is not None:
            try:
                crit_cnt = sum(1 for a in anns_out if a.get("severity") == "critical")
                self._stats.record_event(
                    "editor_review_completed",
                    project_id=project_id,
                    numeric_value=float(overall),
                    meta={"overall_score": overall, "annotation_count": len(anns_out), "critical_count": crit_cnt},
                )
            except Exception:
                pass
        return EditorReviewRunResponse(
            reviewMode="full_llm",
            review=EditorReviewResponse.model_validate(saved),
            previousOverallScore=prev_score,
            quickMetrics=quick,
            hint="",
        )

    def polish_annotation(
        self,
        project_id: str,
        chapter_id: str,
        review_id: str,
        annotation_id: str,
        *,
        polish_intensity: str = "medium",
    ) -> PolishAnnotationResponse:
        if self._feature_flags is not None:
            self._feature_flags.require_enabled(
                "editorReviewEnabled",
                "主编审稿功能已在设置中关闭，如需使用请前往「功能开关与护栏」开启。",
            )
        chapter = self._ws.get_chapter(project_id, chapter_id)
        if chapter.status == "locked":
            raise ChapterLockedError("本章已定稿锁定，请先解锁后再按批注精修。")

        try:
            review = self._ws.get_editor_review(project_id, review_id, chapter_id=chapter_id)
        except KeyError as exc:
            raise EditorReviewAnnotationNotFoundError() from exc

        target_ann = next(
            (a for a in (review.get("annotations") or []) if isinstance(a, dict) and str(a.get("id")) == annotation_id),
            None,
        )
        if target_ann is None:
            raise EditorReviewAnnotationNotFoundError()

        content = chapter.content or ""
        paras = split_paragraphs(content)
        p_idx = int(target_ann.get("paragraphIndex") or 1)
        excerpt = str(target_ann.get("targetExcerpt") or "").strip()
        expected_hash = str(review.get("chapterContentHash") or "")
        current_hash = compute_text_hash(content)

        # B-05: Strict content-drift check to prevent editing the wrong paragraph
        if expected_hash and current_hash != expected_hash:
            prefix = excerpt[: min(len(excerpt), 12)]
            still_aligned = (
                1 <= p_idx <= len(paras)
                and bool(prefix)
                and paras[p_idx - 1].startswith(prefix)
            )
            if not still_aligned:
                raise RevisionConflictError(
                    "正文在审稿后已被修改且目标段落位置发生变化，请重新审稿后再按批注精修。",
                    expected_hash=expected_hash,
                    current_hash=current_hash,
                )

        if not paras or p_idx < 1 or p_idx > len(paras):
            raise RevisionConflictError("目标段落已不存在，请重新审稿后重试。")

        target_para = paras[p_idx - 1]
        ctx_before = paras[p_idx - 2] if p_idx >= 2 else ""
        ctx_after = paras[p_idx] if p_idx < len(paras) else ""
        intensity = polish_intensity if polish_intensity in ("light", "medium", "deep") else "medium"
        advice = str(target_ann.get("actionableAdvice") or target_ann.get("diagnosis") or "").strip()

        if self._workflow is None:
            raise RuntimeError("WorkflowService 未注入 EditorReviewService。")

        fusion_res = self._workflow.run_fusion(
            FusionWorkflowRequest(
                projectId=project_id,
                chapterId=chapter_id,
                sourceText=target_para,
                paragraphIds=[f"p{p_idx}"],
                userGoal=f"按主编批注精修：{target_ann.get('issueTitle', '')}",
                contextBefore=ctx_before or None,
                contextAfter=ctx_after or None,
                polishIntensity=intensity,  # type: ignore[arg-type]
                reviewAdvice=advice,
            )
        )
        rev = fusion_res.revision_record
        if self._diff is None:
            raise RuntimeError("DiffService 未注入 EditorReviewService。")
        diff = self._diff.get_revision_diff(project_id, rev.id)

        if self._stats is not None:
            try:
                self._stats.record_event(
                    "editor_review_annotation_polished",
                    project_id=project_id,
                    numeric_value=1.0,
                    meta={
                        "dimension": str(target_ann.get("dimension") or "pacing_payoff"),
                        "polish_intensity": intensity,
                    },
                )
            except Exception:
                pass
        return PolishAnnotationResponse(revision=rev, diff=diff)
