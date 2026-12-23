from __future__ import annotations

import os
from functools import lru_cache
from pathlib import Path

from .knowledge import RealKnowledgeStore
from .llm import LangChainLLMClient, StubLLMClient
from .llm.config import get_profile
from .services.creation_service import CreationService
from .services.diagnosis_service import DiagnosisService
from .services.gate_service import GateService
from .services.material_library_service import MaterialLibraryService
from .services.revision_service import RevisionService
from .services.summary_service import ChapterSummarizer
from .services.verify_service import ConsistencyVerifier
from .services.workflow_service import WorkflowService
from .services.workspace_service import WorkspaceService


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
def llm_client():
    """LLM 客户端单例（供结构化诊断/修订/摘要等独立接口使用）。"""
    if os.environ.get("WRITER_AGENT_LLM_MODE", "").lower() in ("stub", "off", "0"):
        return StubLLMClient()
    profile = get_profile()
    if profile is None or not profile.api_key:
        return StubLLMClient()
    try:
        return LangChainLLMClient(profile)
    except Exception:
        return StubLLMClient()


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
