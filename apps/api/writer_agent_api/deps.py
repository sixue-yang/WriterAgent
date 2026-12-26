from __future__ import annotations

import logging
import os
from functools import lru_cache
from pathlib import Path
from typing import Any

from .knowledge import RealKnowledgeStore
from .llm import DynamicLLMClient
from .services.creation_service import CreationService
from .services.demo_seed_service import DemoSeedService
from .services.diagnosis_service import DiagnosisService
from .services.diff_service import DiffService
from .services.editor_review_service import EditorReviewService
from .services.export_service import ExportService
from .services.feature_flags_service import FeatureFlagsService
from .services.gate_service import GateService
from .services.material_library_service import MaterialLibraryService
from .services.memory_sync_service import MemorySyncService
from .services.plagiarism_guard import PlagiarismGuard
from .services.revision_service import RevisionService
from .services.source_extract_service import SourceExtractService
from .services.stats_service import StatsService
from .services.summary_service import ChapterSummarizer
from .services.txt_import_service import TxtImportService
from .services.verify_service import ConsistencyVerifier
from .services.workflow_service import WorkflowService
from .services.workspace_service import WorkspaceService

logger = logging.getLogger(__name__)

_EXTRA_CACHED_FACTORIES: list[Any] = []


def _tracked_lru_cache(fn):
    """Register an @lru_cache(maxsize=1) singleton so runtime_dir.cache_clear() resets it too."""
    cached = lru_cache(maxsize=1)(fn)
    _EXTRA_CACHED_FACTORIES.append(cached)
    return cached


class _RuntimeDirCache:
    """Drop-in lru_cache wrapper for runtime_dir() that cascades cache_clear() to v1.2/v1.3 singletons."""

    def __init__(self, fn) -> None:
        self._cached = lru_cache(maxsize=1)(fn)
        self.__name__ = fn.__name__
        self.__doc__ = fn.__doc__

    def __call__(self) -> Path:
        return self._cached()

    def cache_info(self):
        return self._cached.cache_info()

    def cache_clear(self) -> None:
        self._cached.cache_clear()
        for factory in _EXTRA_CACHED_FACTORIES:
            factory.cache_clear()


@_RuntimeDirCache
def runtime_dir() -> Path:
    base = Path(os.environ.get("WRITER_AGENT_RUNTIME", ".runtime")).resolve()
    path = base / "api"
    path.mkdir(parents=True, exist_ok=True)
    return path


@_tracked_lru_cache
def feature_flags_service() -> FeatureFlagsService:
    """本地持久化功能开关与护栏阈值单例（热生效）。"""
    return FeatureFlagsService(runtime_dir() / "feature_flags.json")


@_tracked_lru_cache
def plagiarism_guard() -> PlagiarismGuard:
    """全站唯一防洗稿引擎单例（与 FeatureFlags 阈值实时联动）。"""
    return PlagiarismGuard(feature_flags=feature_flags_service())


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
        style_service=style_service(),
        plagiarism_guard=plagiarism_guard(),
        feature_flags=feature_flags_service(),
        stats_service=stats_service(),
    )


@lru_cache(maxsize=1)
def creation_service() -> CreationService:
    """创作链服务单例（注入 style_service，与 MCP get_writing_brief 统一 style_anchor 真相源）。"""
    return CreationService(
        workspace_service(),
        knowledge_store(),
        llm_client(),
        style_service=style_service(),
    )


@lru_cache(maxsize=1)
def gate_service() -> GateService:
    """阶段体检服务单例（顾问式健康度评估）。"""
    return GateService(workspace_service())


@lru_cache(maxsize=1)
def style_service():
    """风格包提取、FTS5 微场景检索与 0-Token 去 AI 味体检服务单例（v1.3 统一接入 PlagiarismGuard）。"""
    from .services.style_service import StyleService

    return StyleService(
        runtime_dir() / "styles.db",
        llm=llm_client(),
        plagiarism_guard=plagiarism_guard(),
        workspace=workspace_service(),
        feature_flags=feature_flags_service(),
    )


@lru_cache(maxsize=1)
def llm_settings_service():
    """运行时 LLM API Base / Key / 模型配置服务单例。"""
    from .services.llm_settings_service import LlmSettingsService

    return LlmSettingsService(runtime_dir() / "llm_settings.json")


@lru_cache(maxsize=1)
def dsh_runner():
    """DeepSeek Harness 运行时单例（v1.3 注入 feature_flags 与网文参数 P1 块）。"""
    from .services.dsh_runner import DshRunner

    return DshRunner(
        workspace=workspace_service(),
        runtime_root=runtime_dir(),
        llm_settings=llm_settings_service(),
        feature_flags=feature_flags_service(),
    )


@lru_cache(maxsize=1)
def memory_sync_service() -> MemorySyncService:
    """后台异步记忆同步队列单例（v1.3 接入 FeatureFlags autoMemorySync 热开关）。"""
    return MemorySyncService(
        workspace=workspace_service(),
        summarizer=summarizer(),
        llm=llm_client(),
        feature_flags=feature_flags_service(),
    )


@lru_cache(maxsize=1)
def export_service() -> ExportService:
    """单章、整书（TXT/MD/DOCX）、设定集（MD/JSON）与受控沙箱导出服务单例。"""
    return ExportService(workspace_service(), runtime_root=runtime_dir())


@_tracked_lru_cache
def diff_service() -> DiffService:
    """段落级 Patch、红绿 Diff 计算、字数突降护栏、洗稿 Hunk 标注与修订生命周期服务单例。"""
    return DiffService(
        workspace_service(),
        feature_flags=feature_flags_service(),
        plagiarism_guard=plagiarism_guard(),
        stats_service=stats_service(),
    )


@_tracked_lru_cache
def txt_import_service() -> TxtImportService:
    """老书 .txt 自动分卷分章预览与单事务导入服务单例（v1.2 M2-4）。"""
    return TxtImportService(workspace_service())


@_tracked_lru_cache
def stats_service() -> StatsService:
    """纯本地隐私创作统计与效能事件服务单例（v1.3 M3-5）。"""
    return StatsService(workspace_service())


@_tracked_lru_cache
def source_extract_service() -> SourceExtractService:
    """标杆原文双提炼（风格包 + 6 大标准文笔素材）服务单例（v1.3 M3-1）。"""
    return SourceExtractService(
        style_service(),
        material_service(),
        workspace=workspace_service(),
        llm=llm_client(),
        feature_flags=feature_flags_service(),
        stats_service=stats_service(),
    )


@_tracked_lru_cache
def editor_review_service() -> EditorReviewService:
    """主编级四维审稿与防漂移批注精修服务单例（v1.3 M3-3）。"""
    return EditorReviewService(
        workspace_service(),
        llm_client(),
        workflow_service=workflow_service(),
        diff_service=diff_service(),
        style_service=style_service(),
        feature_flags=feature_flags_service(),
        stats_service=stats_service(),
    )


@_tracked_lru_cache
def demo_seed_service() -> DemoSeedService:
    """幂等零 LLM 体验示例书种子服务单例（v1.3 M3-4）。"""
    return DemoSeedService(
        workspace_service(),
        stats_service=stats_service(),
    )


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
