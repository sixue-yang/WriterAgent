"""REST API router for purely local privacy-first writing statistics (v1.3 M3-5 / AC-22)."""

from __future__ import annotations

from fastapi import APIRouter, Query

from ..deps import stats_service
from ..schemas import DomainError, LocalStatsClearResponse, LocalStatsResponse

router = APIRouter(prefix="/api/stats", tags=["stats"])


@router.get(
    "/local",
    response_model=LocalStatsResponse,
    response_model_by_alias=True,
)
def get_local_stats(
    days: int = Query(default=7),
    projectId: str | None = Query(default=None),
    project_id: str | None = Query(default=None),
) -> LocalStatsResponse:
    """查询纯本地码字与精修效能统计（仅允许 days=7 或 days=30，严禁外传或泄露正文/书名/密钥）。"""
    if days not in (7, 30):
        raise DomainError(
            "统计时间范围仅支持近 7 日或近 30 日（days=7 或 days=30）。",
            code="VALIDATION_ERROR",
            status_code=422,
        )
    effective_project_id = (projectId if projectId is not None else project_id) or None
    return stats_service().get_local_stats(days=days, project_id=effective_project_id)


@router.delete(
    "/local",
    response_model=LocalStatsClearResponse,
    response_model_by_alias=True,
)
def clear_local_stats() -> LocalStatsClearResponse:
    """一键清空本地统计表（writing_stats_daily 与 local_metric_events），零触碰任何小说业务数据。"""
    return stats_service().clear_local_stats()
