from __future__ import annotations

import logging
from typing import Any

from ..llm import BaseLLMClient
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
)
from .diagnosis_service import DiagnosisService
from .diff_service import (
    DiffService,
    SegmentAmbiguousError,
    SegmentNotFoundError,
    compute_text_hash,
    normalize_newlines,
    split_paragraphs,
)
from .material_library_service import MaterialLibraryService
from .revision_service import RevisionService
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
    ) -> None:
        self.workspace = workspace
        self.diagnosis = diagnosis
        self.materials = materials
        self.revision = revision
        self._llm = llm
        self._gate = gate  # GateService 单例（不类型注解，避免循环 import）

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

        revision = self.revision.revise(
            ReviseRequest(
                projectId=request.project_id,
                chapterId=request.chapter_id,
                sourceText=request.source_text,
                diagnosis=diagnosis_payload,
                fusionHints=revise_fusion_hints,
                contextBefore=ctx_before or None,
                contextAfter=ctx_after or None,
                context=context,
            )
        )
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
        )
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
