"""REST API router for single-chapter, full-book (TXT/MD/DOCX), and Story Bible (MD/JSON) export (v1.2 M2-4)."""

from __future__ import annotations

from fastapi import APIRouter, Query
from fastapi.responses import JSONResponse, Response

from ..deps import export_service
from ..services.export_service import ExportArtifact, ExportError

router = APIRouter(prefix="/api", tags=["export"])


def _build_export_response(artifact: ExportArtifact) -> Response:
    return Response(
        content=artifact.payload_bytes,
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
    includeVolumes: bool | None = Query(default=None),
    include_volumes: bool = Query(default=True),
    skipEmpty: bool | None = Query(default=None),
    skip_empty: bool = Query(default=False),
) -> Response:
    """导出整书为 UTF-8 纯文本（.txt）、Markdown（.md）或 Word（.docx）。"""
    effective_include_volumes = includeVolumes if includeVolumes is not None else include_volumes
    effective_skip_empty = skipEmpty if skipEmpty is not None else skip_empty
    try:
        artifact = export_service().export_project(
            project_id,
            fmt=format,
            include_volumes=effective_include_volumes,
            skip_empty=effective_skip_empty,
            channel="web",
        )
    except KeyError:
        return JSONResponse(
            status_code=404,
            content={"detail": "资源不存在或无权访问。", "code": "RESOURCE_NOT_FOUND"},
        )
    except ExportError as exc:
        return JSONResponse(
            status_code=exc.status_code,
            content=exc.to_payload(),
        )
    return _build_export_response(artifact)


@router.get("/projects/{project_id}/chapters/{chapter_id}/export")
def export_chapter(
    project_id: str,
    chapter_id: str,
    format: str = Query(default="txt"),
) -> Response:
    """导出单章为 UTF-8 纯文本（.txt）、Markdown（.md）或 Word（.docx），空章允许仅导出标题。"""
    try:
        artifact = export_service().export_chapter(project_id, chapter_id, fmt=format, channel="web")
    except KeyError:
        return JSONResponse(
            status_code=404,
            content={"detail": "资源不存在或无权访问。", "code": "RESOURCE_NOT_FOUND"},
        )
    except ExportError as exc:
        return JSONResponse(
            status_code=exc.status_code,
            content=exc.to_payload(),
        )
    return _build_export_response(artifact)


@router.get("/projects/{project_id}/export-bible")
def export_story_bible(
    project_id: str,
    format: str = Query(default="md"),
    sections: str | None = Query(default=None),
) -> Response:
    """导出设定集备份（.md 或 .json，含 schemaVersion: 1.2，0 章作品也允许正常导出）。"""
    try:
        artifact = export_service().export_story_bible(
            project_id,
            fmt=format,
            sections=sections,
            channel="web",
        )
    except KeyError:
        return JSONResponse(
            status_code=404,
            content={"detail": "资源不存在或无权访问。", "code": "RESOURCE_NOT_FOUND"},
        )
    except ExportError as exc:
        return JSONResponse(
            status_code=exc.status_code,
            content=exc.to_payload(),
        )
    return _build_export_response(artifact)
