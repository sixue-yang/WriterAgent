from __future__ import annotations

import logging

from ..llm import BaseLLMClient
from ..schemas import (
    DiagnoseRequest,
    DiagnoseWorkflowRequest,
    DiagnoseWorkflowResponse,
    FusionWorkflowRequest,
    FusionWorkflowResponse,
    MaterialSearchRequest,
    ReviseRequest,
)
from .diagnosis_service import DiagnosisService
from .material_library_service import MaterialLibraryService
from .revision_service import RevisionService
from .workspace_service import WorkspaceService


logger = logging.getLogger(__name__)


class WorkflowService:
    """诊断与融合修订工作流。

    聊天路径已全部迁到 ``routers/chat.py``（IntakeGraph / PhaseGraph）。
    本类原有的 ``send_chat`` / ``send_chat_stream`` 及其模板回复、资产工具执行
    等辅助方法已于 2026-07-29 删除——全仓无调用方。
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

    def run_fusion(self, request: FusionWorkflowRequest) -> FusionWorkflowResponse:
        context = request.context or self.workspace.get_context(request.project_id)
        library_ids = request.library_ids or context.active_material_library_ids or self.workspace.get_project_library_ids(request.project_id)
        run = self.workspace.create_run(
            request.project_id,
            request.chapter_id,
            "fusion_revision",
            request.user_goal,
            context,
            {"sourceText": request.source_text, "paragraphIds": request.paragraph_ids, "libraryIds": library_ids},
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
        paragraph = diagnosis.paragraphs[0]
        material_result = self.materials.search(
            MaterialSearchRequest(
                libraryIds=library_ids,
                problems=paragraph.problems,
                needCategories=paragraph.need_categories,
                needTypes=paragraph.need_types,
                query=paragraph.material_query,
                limit=12,
            )
        )
        material_payload = material_result.model_dump(by_alias=True)
        self.workspace.save_retrieval(run.id, request.project_id, request.chapter_id, paragraph.material_query, library_ids, material_payload)
        revision = self.revision.revise(
            ReviseRequest(
                projectId=request.project_id,
                chapterId=request.chapter_id,
                sourceText=request.source_text,
                diagnosis=diagnosis_payload,
                fusionHints=material_payload,
                context=context,
            )
        )
        revision_payload = revision.model_dump(by_alias=True)
        record = self.workspace.save_revision(
            run.id,
            request.project_id,
            request.chapter_id,
            request.source_text,
            revision.revised_text,
            revision.change_summary,
            revision.used_material_ids,
            revision.risk_warnings,
            diagnosis_payload,
            material_payload,
        )
        run = self.workspace.complete_run(
            run.id,
            {"diagnosis": diagnosis_payload, "materials": material_payload, "revision": revision_payload, "revisionId": record.id},
            f"融合修订完成：召回 {len(material_result.hits)} 条素材，生成 1 个修订版本",
        )
        self.workspace.add_message(
            request.project_id,
            context.conversation_id,
            "assistant",
            f"融合修订完成：召回 {len(material_result.hits)} 条素材，已保存版本 {record.id}。",
            {"runId": run.id, "revisionId": record.id, "kind": "fusion_revision"},
        )
        return FusionWorkflowResponse(run=run, diagnosis=diagnosis, materialResult=material_result, revision=revision, revisionRecord=record, workspace=self.workspace.get_workspace(request.project_id))
