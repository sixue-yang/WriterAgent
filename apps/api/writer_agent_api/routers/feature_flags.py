"""REST API router for local hot-reload Feature Flags & guardrail thresholds (v1.3 M3-5 / AC-23)."""

from __future__ import annotations

from fastapi import APIRouter

from ..deps import feature_flags_service, stats_service
from ..schemas import FeatureFlagsResponse, FeatureFlagsUpdateRequest

router = APIRouter(prefix="/api/settings", tags=["settings"])


@router.get(
    "/feature-flags",
    response_model=FeatureFlagsResponse,
    response_model_by_alias=True,
)
def get_feature_flags() -> FeatureFlagsResponse:
    """读取全部 6 项功能开关与护栏阈值当前状态。"""
    return feature_flags_service().get_flags()


@router.put(
    "/feature-flags",
    response_model=FeatureFlagsResponse,
    response_model_by_alias=True,
)
def update_feature_flags(request: FeatureFlagsUpdateRequest) -> FeatureFlagsResponse:
    """局部或全量更新功能开关与护栏阈值，原子落盘并零重启热生效。"""
    svc = feature_flags_service()
    before = svc.get_flags_dict()
    updated = svc.update_flags(request)
    after = updated.model_dump(by_alias=True)
    changed_count = sum(1 for k, v in after.items() if before.get(k) != v)
    try:
        stats_service().record_event(
            "feature_flags_updated",
            numeric_value=float(changed_count),
            meta={
                "changed_keys_count": changed_count,
                "auto_memory_sync": bool(updated.auto_memory_sync),
                "plagiarism_guard": bool(updated.plagiarism_guard),
                "word_count_drop_guard": bool(updated.word_count_drop_guard),
            },
        )
    except Exception:
        pass
    return updated
