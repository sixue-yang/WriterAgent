from __future__ import annotations

import logging
import os
from functools import lru_cache
from pathlib import Path

from .knowledge import RealKnowledgeStore
from .llm import DynamicLLMClient
from .services.creation_service import CreationService
from .services.diagnosis_service import DiagnosisService
from .services.diff_service import DiffService
from .services.export_service import ExportService
from .services.gate_service import GateService
from .services.material_library_service import MaterialLibraryService
from .services.memory_sync_service import MemorySyncService
from .services.revision_service import RevisionService
from .services.summary_service import ChapterSummarizer
from .services.txt_import_service import TxtImportService
from .services.verify_service import ConsistencyVerifier
from .services.workflow_service import WorkflowService
from .services.workspace_service import WorkspaceService

logger = logging.getLogger(__name__)


@lru_cache(maxsize=1)
def runtime_dir() -> Path:
    base = Path(os.environ.get("WRITER_AGENT_RUNTIME", ".runtime")).resolve()
    path = base / "api"
    path.mkdir(parents=True, exist_ok=True)
    return path


@lru_cache(maxsize=1)
def material_service() -> MaterialLibraryService:
    return MaterialLibraryService(runtime_dir() / "materials.db")


@lru_cache(maxsize=1)
def workspace_service() -> WorkspaceService:
    return WorkspaceService(runtime_dir() / "workspace.db", material_service())


@lru_cache(maxsize=1)
def llm_client() -> DynamicLLMClient:
    """统一 LLM 动态代理单例（单一真相源，随 LlmSettingsService 指纹热刷新）。"""
    return DynamicLLMClient(llm_settings_service())


@lru_cache(maxsize=1)
def summarizer() -> ChapterSummarizer:
    """章节摘要器单例。"""
    return ChapterSummarizer(workspace_service(), llm_client())


@lru_cache(maxsize=1)
def verifier() -> ConsistencyVerifier:
    """一致性检查器单例。"""
    return ConsistencyVerifier(workspace_service(), llm_client())


@lru_cache(maxsize=1)
def knowledge_store() -> RealKnowledgeStore:
    """知识系统单例（装配 + 提取 + 一致性 + 查询）。"""
    return RealKnowledgeStore(
        workspace_service(), summarizer(), verifier(), llm_client()
    )


@lru_cache(maxsize=1)
def diagnosis_service() -> DiagnosisService:
    return DiagnosisService(llm_client())


@lru_cache(maxsize=1)
def revision_service() -> RevisionService:
    return RevisionService(llm_client())


@lru_cache(maxsize=1)
def workflow_service() -> WorkflowService:
    return WorkflowService(
        workspace_service(),
        diagnosis_service(),
        material_service(),
        revision_service(),
        llm_client(),
        gate_service(),
    )


@lru_cache(maxsize=1)
def creation_service() -> CreationService:
    """创作链服务单例。"""
    return CreationService(workspace_service(), knowledge_store(), llm_client())


@lru_cache(maxsize=1)
def gate_service() -> GateService:
    """阶段体检服务单例（顾问式健康度评估）。"""
    return GateService(workspace_service())


@lru_cache(maxsize=1)
def style_service():
    """风格包提取、FTS5 微场景检索与 0-Token 去 AI 味体检服务单例。"""
    from .services.style_service import StyleService

    return StyleService(runtime_dir() / "styles.db", llm=llm_client())


@lru_cache(maxsize=1)
def llm_settings_service():
    """运行时 LLM API Base / Key / 模型配置服务单例。"""
    from .services.llm_settings_service import LlmSettingsService

    return LlmSettingsService(runtime_dir() / "llm_settings.json")


@lru_cache(maxsize=1)
def dsh_runner():
    """DeepSeek Harness 运行时单例。"""
    from .services.dsh_runner import DshRunner

    return DshRunner(
        workspace=workspace_service(),
        runtime_root=runtime_dir(),
        llm_settings=llm_settings_service(),
    )


@lru_cache(maxsize=1)
def memory_sync_service() -> MemorySyncService:
    """后台异步记忆同步队列单例。"""
    return MemorySyncService(
        workspace=workspace_service(),
        summarizer=summarizer(),
        llm=llm_client(),
    )


@lru_cache(maxsize=1)
def export_service() -> ExportService:
    """单章、整书（TXT/MD/DOCX）、设定集（MD/JSON）与受控沙箱导出服务单例。"""
    return ExportService(workspace_service(), runtime_root=runtime_dir())


@lru_cache(maxsize=1)
def diff_service() -> DiffService:
    """段落级 Patch、红绿 Diff 计算、字数突降护栏与修订生命周期服务单例（v1.2 M2-2）。"""
    return DiffService(workspace_service())


@lru_cache(maxsize=1)
def txt_import_service() -> TxtImportService:
    """老书 .txt 自动分卷分章预览与单事务导入服务单例（v1.2 M2-4）。"""
    return TxtImportService(workspace_service())


def delete_project_cascade(project_id: str) -> None:
    """按 RFC §2.3 顺序级联删除项目：取消记忆队列 → workspace.db → materials.db → styles.db → dsh 目录。"""
    memory_sync_service().cancel_project(project_id)
    workspace_service().delete_project(project_id)
    try:
        material_service().delete_project_links(project_id)
    except Exception:
        logger.warning("Failed to delete material links for project_id=%s", project_id, exc_info=True)
    try:
        style_service().unbind_project_style(project_id)
    except Exception:
        logger.warning("Failed to unbind style profile for project_id=%s", project_id, exc_info=True)
    try:
        dsh_runner().cleanup_project_home(project_id)
    except Exception:
        logger.warning("Failed to cleanup DSH home for project_id=%s", project_id, exc_info=True)
