from __future__ import annotations

import inspect
import logging
from typing import Any

from ..llm import BaseLLMClient, require_llm_configured
from ..schemas import (
    DiagnoseRequest,
    DiagnoseWorkflowRequest,
    DiagnoseWorkflowResponse,
    FusionWorkflowRequest,
    FusionWorkflowResponse,
    MaterialHit,
    MaterialSearchRequest,
    MaterialSearchResponse,
    ReviseRequest,
    RevisionDiffResponse,
    RevisionRecordResponse,
)
from .creation_service import ChapterLockedError
from .diagnosis_service import DiagnosisService
from .diff_service import (
    DiffService,
    RevisionInvalidStateError,
    SegmentAmbiguousError,
    SegmentNotFoundError,
    compute_text_hash,
    join_paragraphs,
    normalize_newlines,
    split_paragraphs,
)
from .material_library_service import MaterialLibraryService
from .plagiarism_guard import PlagiarismGuard, collect_project_whitelist
from .revision_service import RevisionService
from .style_service import scan_prose_deterministic
from .workspace_service import WorkspaceService


logger = logging.getLogger(__name__)


def _dedup_preserve(items: list[str]) -> list[str]:
    seen: set[str] = set()
    out: list[str] = []
    for item in items:
        clean = str(item or "").strip()
        if clean and clean not in seen:
            seen.add(clean)
            out.append(clean)
    return out


class WorkflowService:
    """诊断与融合修订工作流（v1.2 AC-14 修复多段全量素材检索 + B-04 前后只读语境 + pending 候选稿）。

    聊天路径已全部迁到 ``routers/chat.py``（IntakeGraph / PhaseGraph）。
    """

    def __init__(
        self,
        workspace: WorkspaceService,
        diagnosis: DiagnosisService,
        materials: MaterialLibraryService,
        revision: RevisionService,
        llm: BaseLLMClient | None = None,
        gate=None,
        *,
        style_service: Any = None,
        plagiarism_guard: PlagiarismGuard | None = None,
        feature_flags: Any = None,
        stats_service: Any = None,
    ) -> None:
        self.workspace = workspace
        self.diagnosis = diagnosis
        self.materials = materials
        self.revision = revision
        self._llm = llm
        self._gate = gate  # GateService 单例（不类型注解，避免循环 import）
        self._styles = style_service
        self._feature_flags = feature_flags
        self._plagiarism_guard = plagiarism_guard or PlagiarismGuard(feature_flags=feature_flags)
        self._stats = stats_service

    def run_diagnose(self, request: DiagnoseWorkflowRequest) -> DiagnoseWorkflowResponse:
        run = self.workspace.create_run(
            request.project_id,
            request.chapter_id,
            "diagnose",
            request.user_goal,
            request.context,
            {"sourceText": request.source_text, "paragraphIds": request.paragraph_ids},
        )
        diagnosis = self.diagnosis.diagnose(
            DiagnoseRequest(
                projectId=request.project_id,
                chapterId=request.chapter_id,
                sourceText=request.source_text,
                paragraphIds=request.paragraph_ids,
                userGoal=request.user_goal,
                context=request.context,
            )
        )
        diagnosis_payload = diagnosis.model_dump(by_alias=True)
        self.workspace.save_diagnosis(run.id, request.project_id, request.chapter_id, request.source_text, diagnosis_payload)
        run = self.workspace.complete_run(run.id, {"diagnosis": diagnosis_payload}, f"诊断完成：{len(diagnosis.paragraphs)} 个段落")
        self.workspace.add_message(
            request.project_id,
            request.context.conversation_id if request.context else None,
            "assistant",
            f"已完成诊断：识别 {len(diagnosis.paragraphs)} 个段落问题，并生成素材检索需求。",
            {"runId": run.id, "kind": "diagnose"},
        )
        return DiagnoseWorkflowResponse(run=run, diagnosis=diagnosis, workspace=self.workspace.get_workspace(request.project_id))

    def _search_materials_across_paragraphs(
        self,
        library_ids: list[str],
        paragraphs: list[Any],
        *,
        limit: int = 12,
    ) -> tuple[MaterialSearchResponse, str]:
        """AC-14：多段诊断时聚合全部段落的 problems/need_categories/need_types/material_query 检索并合并去重。"""
        if not paragraphs:
            empty = MaterialSearchResponse(hits=[], fusionHints=[], wordBank={}, sentencePatterns=[])
            return empty, ""

        all_problems = _dedup_preserve([p for para in paragraphs for p in (para.problems or [])])
        all_categories = _dedup_preserve([c for para in paragraphs for c in (para.need_categories or [])])
        all_types = _dedup_preserve([t for para in paragraphs for t in (para.need_types or [])]) or [
            "word",
            "sentence",
            "paragraph-template",
        ]
        all_queries = _dedup_preserve([para.material_query for para in paragraphs if (para.material_query or "").strip()])
        combined_query = " ".join(all_queries)

        if len(paragraphs) == 1:
            single_res = self.materials.search(
                MaterialSearchRequest(
                    libraryIds=library_ids,
                    problems=all_problems,
                    needCategories=all_categories,
                    needTypes=all_types,
                    query=combined_query,
                    limit=limit,
                )
            )
            return single_res, combined_query

        # Multi-paragraph retrieval: run aggregated search plus per-paragraph searches, merge & deduplicate by hit.id
        hits_by_id: dict[str, MaterialHit] = {}
        merged_hints: list[str] = []
        merged_word_bank: dict[str, list[str]] = {}
        merged_patterns: list[str] = []

        def _absorb(res: MaterialSearchResponse) -> None:
            for hit in res.hits:
                prev = hits_by_id.get(hit.id)
                if prev is None or hit.score > prev.score:
                    hits_by_id[hit.id] = hit
            merged_hints.extend(res.fusion_hints or [])
            for cat, words in (res.word_bank or {}).items():
                bucket = merged_word_bank.setdefault(cat, [])
                for w in words:
                    if w not in bucket:
                        bucket.append(w)
            merged_patterns.extend(res.sentence_patterns or [])

        # 1) Combined query across all paragraphs
        _absorb(
            self.materials.search(
                MaterialSearchRequest(
                    libraryIds=library_ids,
                    problems=all_problems,
                    needCategories=all_categories,
                    needTypes=all_types,
                    query=combined_query,
                    limit=limit,
                )
            )
        )
        # 2) Individual paragraph queries to guarantee no paragraph's distinct keywords/categories are drowned out
        per_para_limit = max(4, min(8, limit))
        for para in paragraphs:
            _absorb(
                self.materials.search(
                    MaterialSearchRequest(
                        libraryIds=library_ids,
                        problems=list(para.problems or []),
                        needCategories=list(para.need_categories or []),
                        needTypes=list(para.need_types or []) or ["word", "sentence", "paragraph-template"],
                        query=para.material_query or "",
                        limit=per_para_limit,
                    )
                )
            )

        sorted_hits = sorted(hits_by_id.values(), key=lambda h: h.score, reverse=True)[:limit]
        merged = MaterialSearchResponse(
            hits=sorted_hits,
            fusionHints=_dedup_preserve(merged_hints)[:8],
            wordBank=merged_word_bank,
            sentencePatterns=_dedup_preserve(merged_patterns)[:8],
        )
        return merged, combined_query

    def run_fusion(self, request: FusionWorkflowRequest) -> FusionWorkflowResponse:
        context = request.context or self.workspace.get_context(request.project_id)
        library_ids = request.library_ids or context.active_material_library_ids or self.workspace.get_project_library_ids(request.project_id)
        ctx_before = (request.context_before or "").strip()
        ctx_after = (request.context_after or "").strip()

        run = self.workspace.create_run(
            request.project_id,
            request.chapter_id,
            "fusion_revision",
            request.user_goal,
            context,
            {
                "sourceText": request.source_text,
                "paragraphIds": request.paragraph_ids,
                "libraryIds": library_ids,
                "hasContextBefore": bool(ctx_before),
                "hasContextAfter": bool(ctx_after),
            },
        )
        diagnosis = self.diagnosis.diagnose(
            DiagnoseRequest(
                projectId=request.project_id,
                chapterId=request.chapter_id,
                sourceText=request.source_text,
                paragraphIds=request.paragraph_ids,
                userGoal=request.user_goal,
                context=context,
            )
        )
        diagnosis_payload = diagnosis.model_dump(by_alias=True)
        self.workspace.save_diagnosis(run.id, request.project_id, request.chapter_id, request.source_text, diagnosis_payload)

        material_result, combined_query = self._search_materials_across_paragraphs(
            library_ids,
            diagnosis.paragraphs,
            limit=12,
        )
        material_payload = material_result.model_dump(by_alias=True)
        self.workspace.save_retrieval(
            run.id,
            request.project_id,
            request.chapter_id,
            combined_query,
            library_ids,
            material_payload,
        )

        # Engine A (v1.3 M3-1): fetch bound or explicitly specified style profile anchor
        polish_intensity = request.polish_intensity if request.polish_intensity in ("light", "medium", "deep") else "medium"
        style_anchor: dict[str, Any] | None = None
        if self._styles is not None:
            try:
                style_anchor = self._styles.build_style_injection_block(
                    request.project_id,
                    scene_query=combined_query,
                    limit=2,
                    profile_id=request.style_profile_id,
                )
            except Exception:
                logger.warning("Failed to build style injection block for project_id=%s", request.project_id, exc_info=True)
                style_anchor = None

        # B-04：前后只读语境（强约束仅重写目标段，严禁改动上下语境）
        revise_fusion_hints = dict(material_payload)
        if ctx_before or ctx_after:
            extra_hints = list(revise_fusion_hints.get("fusionHints") or [])
            extra_hints.append("仅重写目标段，以下前后只读语境仅供衔接人称、语气与场景，严禁改动上下文任何一字")
            if ctx_before:
                extra_hints.append(f"【只读上文语境】{ctx_before[:400]}")
            if ctx_after:
                extra_hints.append(f"【只读下文语境】{ctx_after[:400]}")
            revise_fusion_hints["fusionHints"] = extra_hints
            revise_fusion_hints["contextBefore"] = ctx_before
            revise_fusion_hints["contextAfter"] = ctx_after

        before_scan = scan_prose_deterministic(request.source_text)

        revise_req = ReviseRequest(
            projectId=request.project_id,
            chapterId=request.chapter_id,
            sourceText=request.source_text,
            diagnosis=diagnosis_payload,
            fusionHints=revise_fusion_hints,
            contextBefore=ctx_before or None,
            contextAfter=ctx_after or None,
            polishIntensity=polish_intensity,
            styleProfileId=request.style_profile_id,
            reviewAdvice=request.review_advice,
            context=context,
        )
        sig_params = inspect.signature(self.revision.revise).parameters
        if "style_anchor" in sig_params:
            revision = self.revision.revise(revise_req, style_anchor=style_anchor)
        else:
            revision = self.revision.revise(revise_req)

        # Build unified plagiarism reference list from style exemplars + used material hits
        lib_names: dict[str, str] = {}
        try:
            lib_names = self.materials.get_library_names(h.library_id for h in material_result.hits)
        except Exception:
            lib_names = {}

        plagiarism_refs: list[dict[str, Any]] = []
        if isinstance(style_anchor, dict):
            for ex in style_anchor.get("exemplars") or []:
                ex_text = str(ex.get("text") or "").strip()
                if ex_text:
                    plagiarism_refs.append(
                        {
                            "sourceType": "style",
                            "sourceName": str(style_anchor.get("profileName") or "风格包"),
                            "sceneType": str(ex.get("sceneType") or ""),
                            "text": ex_text[:400],
                        }
                    )
        for hit in material_result.hits[:12]:
            if hit.text and hit.text.strip():
                plagiarism_refs.append(
                    {
                        "sourceType": "material",
                        "sourceName": lib_names.get(hit.library_id, "文笔素材库"),
                        "sceneType": hit.category,
                        "text": hit.text.strip()[:400],
                    }
                )

        whitelist_terms = collect_project_whitelist(self.workspace, request.project_id)
        pg_enabled, pg_auto_rewrite, _pg_thresh = self._plagiarism_guard.resolve_config()
        pg_report = self._plagiarism_guard.check(
            revision.revised_text,
            plagiarism_refs,
            whitelist_terms=whitelist_terms,
        )

        # B-01: At most 1 automatic anti-plagiarism rewrite when level == "high" and enabled
        if (
            pg_enabled
            and pg_auto_rewrite
            and pg_report["level"] == "high"
            and self._llm is not None
            and bool(getattr(self._llm, "is_real", False))
        ):
            blacklist = [
                str(m.get("matchedText") or m.get("snippet") or "").strip()
                for m in (pg_report.get("matches") or [])
                if str(m.get("matchedText") or m.get("snippet") or "").strip()
            ]
            if blacklist:
                retry_rev = self.revision.revise(
                    ReviseRequest(
                        projectId=request.project_id,
                        chapterId=request.chapter_id,
                        sourceText=request.source_text,
                        diagnosis=diagnosis_payload,
                        fusionHints=revise_fusion_hints,
                        contextBefore=ctx_before or None,
                        contextAfter=ctx_after or None,
                        polishIntensity=polish_intensity,
                        styleProfileId=request.style_profile_id,
                        reviewAdvice=request.review_advice,
                        context=context,
                    ),
                    style_anchor=style_anchor,
                    plagiarism_blacklist=blacklist,
                )
                revision = retry_rev
                pg_report = self._plagiarism_guard.check(
                    revision.revised_text,
                    plagiarism_refs,
                    whitelist_terms=whitelist_terms,
                )
                pg_report["autoRewritten"] = True

        after_scan = scan_prose_deterministic(revision.revised_text)
        before_cliches = {h["pattern"] for h in before_scan.get("aiHits") or [] if not h.get("exempt")}
        after_cliches = {h["pattern"] for h in after_scan.get("aiHits") or [] if not h.get("exempt")}
        resolved_cliches = sorted(before_cliches - after_cliches)[:10]

        missing_hint: str | None = None
        if style_anchor is None and not material_result.hits:
            missing_hint = "未绑定风格包且未启用文笔素材库，绑定后双引擎润色效果更佳。"
        elif style_anchor is None:
            missing_hint = "未绑定风格包，绑定后可进一步贴合目标文风。"
        elif not material_result.hits:
            missing_hint = "未启用文笔素材库，提炼素材后画面感更强。"

        style_profile_meta: dict[str, Any] | None = None
        if isinstance(style_anchor, dict):
            vc = style_anchor.get("voiceConstitution") or {}
            key_rules = [str(r)[:40] for r in (vc.get("rhythmRules") or [])[:2]]
            style_profile_meta = {
                "id": style_anchor.get("profileId"),
                "name": style_anchor.get("profileName"),
                "keyRules": key_rules,
            }

        used_materials_meta = [
            {
                "id": hit.id,
                "libraryName": lib_names.get(hit.library_id, "文笔素材库"),
                "category": hit.category,
                "usage": hit.usage[:80],
                "snippetPreview": hit.text[:60] + ("…" if len(hit.text) > 60 else ""),
            }
            for hit in material_result.hits[:6]
        ]

        before_score = int(before_scan.get("deAiScore") or 0)
        after_score = int(after_scan.get("deAiScore") or 0)
        provenance: dict[str, Any] = {
            "polishIntensity": polish_intensity,
            "beforeDeAiScore": before_score,
            "afterDeAiScore": after_score,
            "scoreDelta": after_score - before_score,
            "resolvedCliches": resolved_cliches,
            "styleProfile": style_profile_meta,
            "usedMaterials": used_materials_meta,
            "missingEngineHint": missing_hint,
            "plagiarismGuard": pg_report,
        }

        revision_warnings = list(revision.risk_warnings or [])
        if pg_report["level"] == "high":
            revision_warnings.append(
                f"学技法不抄原句：检测到与参考原文存在 {pg_report['maxConsecutiveChars']} 字连续重合，高危段落已默认排除。"
            )
        elif pg_report["level"] == "medium":
            revision_warnings.append(
                f"修订稿与参考原文有 {pg_report['maxConsecutiveChars']} 字相似片段，建议人工微调。"
            )
        revision = revision.model_copy(update={"risk_warnings": revision_warnings})
        revision_payload = revision.model_dump(by_alias=True)

        # 计算基准哈希并将子片段修订精准拼回整章快照，再落库为 pending 候选修订稿（防止 Diff 应用截断整章）
        chapter_snapshot: str | None = None
        is_sub_segment = False
        if request.chapter_id:
            try:
                chapter = self.workspace.get_chapter(request.project_id, request.chapter_id)
                if (chapter.content or "").strip():
                    chapter_snapshot = chapter.content
                    norm_chapter = normalize_newlines(chapter_snapshot).strip()
                    norm_source = normalize_newlines(request.source_text).strip()
                    is_sub_segment = (
                        norm_source != norm_chapter
                        and split_paragraphs(request.source_text) != split_paragraphs(chapter_snapshot)
                    )
            except KeyError:
                chapter_snapshot = None

        saved_source_text = request.source_text
        saved_revised_text = revision.revised_text
        matched_indices: list[int] = []
        base_hash = compute_text_hash(request.source_text)
        if chapter_snapshot is not None:
            base_hash = compute_text_hash(chapter_snapshot)
            saved_source_text = chapter_snapshot
            if is_sub_segment:
                try:
                    saved_revised_text, matched_indices = DiffService.splice_segment_into_chapter(
                        chapter_snapshot,
                        request.source_text,
                        revision.revised_text,
                        paragraph_ids=request.paragraph_ids,
                        context_before=ctx_before,
                        context_after=ctx_after,
                    )
                except (SegmentNotFoundError, SegmentAmbiguousError) as exc:
                    self.workspace.fail_run(run.id, exc.detail)
                    raise

        scope = "segment" if (is_sub_segment or request.paragraph_ids or ctx_before or ctx_after) else "chapter"
        anchor_meta: dict[str, Any] = {
            "paragraphIds": list(request.paragraph_ids or []),
            "contextBefore": ctx_before,
            "contextAfter": ctx_after,
            "paragraphCount": len(diagnosis.paragraphs),
            "splicedIntoChapter": bool(is_sub_segment and chapter_snapshot is not None),
            "plagiarismReferences": plagiarism_refs[:14],
        }
        if matched_indices:
            anchor_meta["matchedParagraphIndices"] = matched_indices

        record = self.workspace.save_revision(
            run.id,
            request.project_id,
            request.chapter_id,
            saved_source_text,
            saved_revised_text,
            revision.change_summary,
            revision.used_material_ids,
            revision.risk_warnings,
            diagnosis_payload,
            material_payload,
            status="pending",
            scope=scope,
            before_snapshot="",
            base_content_hash=base_hash,
            applied_content_hash="",
            source_engine="fusion",
            anchor_meta=anchor_meta,
            polish_intensity=polish_intensity,
            provenance=provenance,
        )

        if self._stats is not None:
            try:
                self._stats.record_event(
                    "plagiarism_guard_triggered",
                    project_id=request.project_id,
                    numeric_value=float(pg_report.get("maxConsecutiveChars") or 0),
                    meta={
                        "level": pg_report.get("level", "safe"),
                        "max_consecutive_chars": int(pg_report.get("maxConsecutiveChars") or 0),
                        "auto_rewritten": bool(pg_report.get("autoRewritten", False)),
                        "threshold_chars": int(pg_report.get("thresholdChars") or 12),
                    },
                )
                for um in used_materials_meta:
                    self._stats.record_event(
                        "material_used",
                        project_id=request.project_id,
                        category=str(um.get("category") or ""),
                        numeric_value=1.0,
                    )
                if style_profile_meta is not None:
                    self._stats.record_event(
                        "style_used",
                        project_id=request.project_id,
                        numeric_value=1.0,
                    )
            except Exception:
                pass
        run = self.workspace.complete_run(
            run.id,
            {"diagnosis": diagnosis_payload, "materials": material_payload, "revision": revision_payload, "revisionId": record.id},
            f"融合修订完成：召回 {len(material_result.hits)} 条素材，生成 1 个待审修订版本",
        )
        self.workspace.add_message(
            request.project_id,
            context.conversation_id,
            "assistant",
            f"融合修订完成：召回 {len(material_result.hits)} 条素材，已保存待审修订版本 {record.id}。",
            {"runId": run.id, "revisionId": record.id, "kind": "fusion_revision"},
        )
        return FusionWorkflowResponse(
            run=run,
            diagnosis=diagnosis,
            materialResult=material_result,
            revision=revision,
            revisionRecord=record,
            workspace=self.workspace.get_workspace(request.project_id),
        )

    def rewrite_plagiarism_hunks(
        self,
        project_id: str,
        revision_id: str,
        *,
        hunk_ids: list[str] | None = None,
        diff_service: DiffService | None = None,
    ) -> tuple[RevisionRecordResponse, RevisionDiffResponse]:
        """Rewrite high-risk (or specified) hunks to remove plagiarism overlap and re-check (B-01 / G-06)."""
        rev = self.workspace.get_revision(revision_id, project_id=project_id)
        if rev.status != "pending":
            raise RevisionInvalidStateError("仅待审（pending）状态的修订记录支持一键避重重写。")
        if rev.chapter_id:
            chapter = self.workspace.get_chapter(project_id, rev.chapter_id)
            if chapter.status == "locked":
                raise ChapterLockedError()
        require_llm_configured(self._llm)

        dsvc = diff_service or DiffService(
            self.workspace,
            feature_flags=self._feature_flags,
            plagiarism_guard=self._plagiarism_guard,
            stats_service=self._stats,
        )
        current_diff = dsvc.get_revision_diff(project_id, revision_id)
        stored_refs = rev.anchor_meta.get("plagiarismReferences") if isinstance(rev.anchor_meta, dict) else []
        refs = stored_refs if isinstance(stored_refs, list) else []
        whitelist = collect_project_whitelist(self.workspace, project_id)

        wanted_ids = set(hunk_ids) if hunk_ids else None
        target_hunks = [
            h
            for h in current_diff.hunks
            if (h.id in wanted_ids if wanted_ids is not None else h.plagiarism_level == "high")
        ]
        if not target_hunks:
            return rev, current_diff

        rev_paras = list(current_diff.revised_paragraphs)
        # Apply in descending new_start order to avoid index shifts
        for hunk in sorted(target_hunks, key=lambda h: h.new_start, reverse=True):
            blacklist = [
                str(m.get("matchedText") or m.get("snippet") or "").strip()
                for m in (hunk.plagiarism_matches or [])
                if str(m.get("matchedText") or m.get("snippet") or "").strip()
            ]
            if not blacklist and isinstance(rev.provenance, dict):
                pg_m = ((rev.provenance.get("plagiarismGuard") or {}).get("matches") or [])
                blacklist = [
                    str(m.get("matchedText") or m.get("snippet") or "").strip()
                    for m in pg_m
                    if str(m.get("matchedText") or m.get("snippet") or "").strip()
                ]
            ctx_before = "\n".join(hunk.context_before)
            ctx_after = "\n".join(hunk.context_after)
            rewrite_src = hunk.revised_text or hunk.original_text
            if not rewrite_src.strip():
                continue
            rewritten = self.revision.revise(
                ReviseRequest(
                    projectId=project_id,
                    chapterId=rev.chapter_id,
                    sourceText=rewrite_src,
                    diagnosis=None,
                    fusionHints={"fusionHints": ["保持剧情事实与情绪不变，彻底换写句式与意象，严禁照抄重合片段"]},
                    contextBefore=ctx_before or None,
                    contextAfter=ctx_after or None,
                    polishIntensity=rev.polish_intensity or "medium",
                ),
                plagiarism_blacklist=blacklist or [rewrite_src[:16]],
            )
            rep_chunks = split_paragraphs(rewritten.revised_text) or [rewritten.revised_text.strip()]
            rev_paras[hunk.new_start : hunk.new_end] = rep_chunks

        new_full_revised = join_paragraphs(rev_paras)
        new_pg = self._plagiarism_guard.check(new_full_revised, refs, whitelist_terms=whitelist)
        new_pg["autoRewritten"] = True

        before_scan = scan_prose_deterministic(rev.source_text)
        after_scan = scan_prose_deterministic(new_full_revised)
        new_prov = dict(rev.provenance or {})
        new_prov["beforeDeAiScore"] = int(before_scan.get("deAiScore") or 0)
        new_prov["afterDeAiScore"] = int(after_scan.get("deAiScore") or 0)
        new_prov["scoreDelta"] = new_prov["afterDeAiScore"] - new_prov["beforeDeAiScore"]
        new_prov["plagiarismGuard"] = new_pg

        warnings = [w for w in (rev.risk_warnings or []) if "学技法不抄原句" not in w and "相似片段" not in w]
        if new_pg["level"] == "high":
            warnings.append(f"学技法不抄原句：复检仍存在 {new_pg['maxConsecutiveChars']} 字重合，请手动微调后再采纳。")
        elif new_pg["level"] == "medium":
            warnings.append(f"避重重写后仍有 {new_pg['maxConsecutiveChars']} 字相似片段，建议人工核对。")

        updated_rev = self.workspace.update_revision_content(
            project_id,
            revision_id,
            revised_text=new_full_revised,
            provenance=new_prov,
            risk_warnings=warnings,
            change_summary=[*(rev.change_summary or []), "已针对高危重合段落执行一键避重重写并复检"],
        )
        updated_diff = dsvc.get_revision_diff(project_id, revision_id, plagiarism_references=refs)
        return updated_rev, updated_diff
