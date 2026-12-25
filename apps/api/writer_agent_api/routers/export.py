"""REST API router for single-chapter and full-book TXT/Markdown export (RFC §3.2.4)."""

from __future__ import annotations

from fastapi import APIRouter, Query
from fastapi.responses import JSONResponse, Response

from ..deps import export_service
from ..services.export_service import ExportArtifact, ExportError

router = APIRouter(prefix="/api", tags=["export"])


def _build_export_response(artifact: ExportArtifact) -> Response:
    return Response(
        content=artifact.content.encode("utf-8"),
        media_type=artifact.media_type,
        headers={
            "Content-Disposition": artifact.content_disposition,
            "X-Export-Chapter-Count": str(artifact.chapter_count),
            "X-Export-Total-Chars": str(artifact.total_chars),
        },
    )


@router.get("/projects/{project_id}/export")
def export_project(
    project_id: str,
    format: str = Query(default="txt"),
    includeVolumes: bool = Query(default=True),
    skipEmpty: bool = Query(default=False),
) -> Response:
    """导出整书为 UTF-8 纯文本（.txt）或 Markdown（.md）。"""
    try:
        artifact = export_service().export_project(
            project_id,
            fmt=format,
            include_volumes=includeVolumes,
            skip_empty=skipEmpty,
        )
    except KeyError:
        return JSONResponse(
            status_code=404,
            content={"detail": "资源不存在或无权访问。", "code": "RESOURCE_NOT_FOUND"},
        )
    except ExportError as exc:
        return JSONResponse(
            status_code=exc.status_code,
            content={"detail": exc.detail, "code": exc.code},
        )
    return _build_export_response(artifact)


@router.get("/projects/{project_id}/chapters/{chapter_id}/export")
def export_chapter(
    project_id: str,
    chapter_id: str,
    format: str = Query(default="txt"),
) -> Response:
    """导出单章为 UTF-8 纯文本（.txt）或 Markdown（.md），空章允许仅导出标题。"""
    try:
        artifact = export_service().export_chapter(project_id, chapter_id, fmt=format)
    except KeyError:
        return JSONResponse(
            status_code=404,
            content={"detail": "资源不存在或无权访问。", "code": "RESOURCE_NOT_FOUND"},
        )
    except ExportError as exc:
        return JSONResponse(
            status_code=exc.status_code,
            content={"detail": exc.detail, "code": exc.code},
        )
    return _build_export_response(artifact)
