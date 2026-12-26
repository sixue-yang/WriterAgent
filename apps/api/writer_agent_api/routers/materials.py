from __future__ import annotations

import logging
import os
import shutil
import uuid
from pathlib import Path

from fastapi import APIRouter, File, Form, Query, UploadFile
from fastapi.responses import JSONResponse

from ..deps import material_service, runtime_dir, source_extract_service, workspace_service
from ..services.export_service import sanitize_export_filename
from ..services.source_extract_service import SourceTextTooShortError
from ..schemas import (
    MaterialImportPathRequest,
    MaterialImportTextRequest,
    MaterialLibraryResponse,
    MaterialSampleResponse,
    MaterialSearchRequest,
    MaterialSearchResponse,
    MaterialStarRequest,
    MaterialStarResponse,
    SourceExtractCommitRequest,
    SourceExtractCommitResponse,
    SourceExtractPreviewResponse,
)

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/api/materials", tags=["materials"])

DEFAULT_MAX_UPLOAD_BYTES = 10 * 1024 * 1024  # 10 MB
UPLOAD_CHUNK_SIZE = 64 * 1024  # 64 KB


def get_max_upload_bytes() -> int:
    raw = (os.environ.get("WRITER_UPLOAD_MAX_BYTES") or "").strip()
    if raw.isdigit():
        val = int(raw)
        if val > 0:
            return val
    return DEFAULT_MAX_UPLOAD_BYTES


class UploadValidationError(Exception):
    """Structured upload error carrying HTTP status code and RFC error code."""

    def __init__(self, status_code: int, code: str, detail: str) -> None:
        super().__init__(detail)
        self.status_code = status_code
        self.code = code
        self.detail = detail

    def to_response(self) -> JSONResponse:
        return JSONResponse(
            status_code=self.status_code,
            content={"detail": self.detail, "code": self.code},
        )


async def save_upload_streaming(
    file: UploadFile,
    *,
    allowed_exts: tuple[str, ...],
    invalid_type_detail: str,
    upload_root: Path | None = None,
) -> tuple[Path, int]:
    """Stream an UploadFile to a UUID-named temporary file enforcing size and extension limits."""
    filename = (file.filename or "").strip()
    ext = Path(filename).suffix.lower() if filename else ""
    if not ext or ext not in allowed_exts:
        logger.warning("security_guard_triggered guard=upload_ext http_status=400 ext=%s", ext)
        raise UploadValidationError(400, "UPLOAD_INVALID_TYPE", invalid_type_detail)

    upload_dir = (upload_root or (runtime_dir() / "uploads"))
    upload_dir.mkdir(parents=True, exist_ok=True)
    tmp_path = upload_dir / f"{uuid.uuid4().hex}{ext}"

    max_bytes = get_max_upload_bytes()
    total = 0
    try:
        with tmp_path.open("wb") as fh:
            while True:
                chunk = await file.read(UPLOAD_CHUNK_SIZE)
                if not chunk:
                    break
                total += len(chunk)
                if total > max_bytes:
                    fh.close()
                    tmp_path.unlink(missing_ok=True)
                    logger.warning(
                        "security_guard_triggered guard=upload_limit http_status=413 limit=%d",
                        max_bytes,
                    )
                    raise UploadValidationError(
                        413,
                        "UPLOAD_TOO_LARGE",
                        "文件大小超过 10MB 上限，请拆分后重新上传。",
                    )
                fh.write(chunk)
    except UploadValidationError:
        tmp_path.unlink(missing_ok=True)
        raise
    except Exception:
        tmp_path.unlink(missing_ok=True)
        raise

    if total == 0:
        tmp_path.unlink(missing_ok=True)
        raise UploadValidationError(400, "UPLOAD_EMPTY_FILE", "上传文件为空。")

    return tmp_path, total


def sanitize_upload_filename(
    raw_name: str | None,
    *,
    fallback_stem: str = "uploaded-file",
    default_ext: str = "",
) -> tuple[str, str]:
    """Strip any directory components and sanitize illegal characters, returning (safe_filename, safe_stem)."""
    leaf = str(raw_name or "").replace("\\", "/").split("/")[-1].strip()
    ext = Path(leaf).suffix.lower() if leaf else default_ext
    stem_raw = Path(leaf).stem if leaf else ""
    safe_stem = sanitize_export_filename(stem_raw, fallback=fallback_stem)
    safe_filename = f"{safe_stem}{ext}" if ext else safe_stem
    return safe_filename, safe_stem


def _coded_error(status_code: int, code: str, detail: str) -> JSONResponse:
    return JSONResponse(status_code=status_code, content={"detail": detail, "code": code})


@router.get("/libraries", response_model=list[MaterialLibraryResponse], response_model_by_alias=True)
def list_libraries() -> list[MaterialLibraryResponse]:
    return material_service().list_libraries()


@router.delete("/libraries/{library_id}")
def delete_library(library_id: str):
    try:
        material_service().delete_library(library_id)
        return {"status": "deleted"}
    except KeyError as exc:
        return _coded_error(404, "RESOURCE_NOT_FOUND", str(exc))


@router.post("/import-file-path", response_model=MaterialLibraryResponse, response_model_by_alias=True)
def import_file_path(request: MaterialImportPathRequest):
    allowed_dir_raw = (os.environ.get("WRITER_IMPORT_ALLOWED_DIR") or "").strip()
    if not allowed_dir_raw:
        logger.warning("security_guard_triggered guard=local_path http_status=403")
        return _coded_error(
            403,
            "IMPORT_PATH_DISABLED",
            "出于安全考虑，本机任意路径导入已停用，请使用“上传文件”或“粘贴文本”导入素材。",
        )

    allowed_root = Path(allowed_dir_raw).resolve()
    try:
        target = Path(request.file_path).resolve()
    except Exception:
        logger.warning("security_guard_triggered guard=local_path http_status=403 reason=resolve_failed")
        return _coded_error(
            403,
            "IMPORT_PATH_DISABLED",
            "出于安全考虑，本机任意路径导入已停用，请使用“上传文件”或“粘贴文本”导入素材。",
        )

    if not target.is_relative_to(allowed_root):
        logger.warning("security_guard_triggered guard=local_path http_status=403 reason=outside_allowed_dir")
        return _coded_error(
            403,
            "IMPORT_PATH_DISABLED",
            "出于安全考虑，仅允许导入白名单目录内的素材文件。",
        )

    if not target.is_file():
        return _coded_error(404, "RESOURCE_NOT_FOUND", "素材包文件不存在。")

    if target.suffix.lower() != ".json":
        return _coded_error(
            400,
            "UPLOAD_INVALID_TYPE",
            "请上传标准 JSON 格式素材包（兼容蛙趣拼文导出格式）。",
        )

    if target.stat().st_size > get_max_upload_bytes():
        return _coded_error(
            413,
            "UPLOAD_TOO_LARGE",
            "文件大小超过 10MB 上限，请拆分后重新上传。",
        )

    try:
        return material_service().import_file_path(str(target), project_id=request.project_id)
    except FileNotFoundError as exc:
        return _coded_error(404, "RESOURCE_NOT_FOUND", str(exc))
    except Exception as exc:
        logger.warning("Failed to import material file path", exc_info=True)
        return _coded_error(400, "MATERIAL_IMPORT_FAILED", f"素材包解析失败：{exc}")


@router.post("/import-upload", response_model=MaterialLibraryResponse, response_model_by_alias=True)
async def import_upload(
    file: UploadFile = File(...),
    project_id: str = Form(default="demo-project", alias="projectId"),
):
    try:
        tmp_path, _size = await save_upload_streaming(
            file,
            allowed_exts=(".json",),
            invalid_type_detail="请上传标准 JSON 格式素材包（兼容蛙趣拼文导出格式）。",
        )
    except UploadValidationError as exc:
        return exc.to_response()

    safe_filename, _safe_stem = sanitize_upload_filename(
        file.filename,
        fallback_stem="uploaded-materials",
        default_ext=".json",
    )
    staging_dir = (tmp_path.parent / f"stage-{uuid.uuid4().hex}").resolve()
    staged_path = (staging_dir / safe_filename).resolve()
    try:
        if not staged_path.is_relative_to(staging_dir) or staged_path.parent != staging_dir:
            return _coded_error(400, "UPLOAD_INVALID_TYPE", "上传文件名包含非法路径字符。")
        staging_dir.mkdir(parents=True, exist_ok=True)
        shutil.move(str(tmp_path), str(staged_path))
        return material_service().import_file_path(str(staged_path), project_id=project_id)
    except Exception as exc:
        logger.warning("Failed to parse uploaded material package", exc_info=True)
        return _coded_error(400, "MATERIAL_IMPORT_FAILED", f"素材包解析失败：{exc}")
    finally:
        tmp_path.unlink(missing_ok=True)
        shutil.rmtree(staging_dir, ignore_errors=True)


@router.post("/import-text", response_model=MaterialLibraryResponse, response_model_by_alias=True)
def import_text(request: MaterialImportTextRequest):
    """把纯文本/Markdown 按句号换行切分成 sentence 素材入库。"""
    if not request.text_content.strip():
        return _coded_error(400, "UPLOAD_EMPTY_FILE", "文本内容为空。")
    try:
        return material_service().import_text_file(
            project_id=request.project_id,
            file_name=request.file_name or "粘贴文本.txt",
            text_content=request.text_content,
            library_name=request.library_name,
        )
    except Exception as exc:
        logger.warning("Failed to import text materials", exc_info=True)
        return _coded_error(400, "MATERIAL_IMPORT_FAILED", str(exc))


@router.get(
    "/libraries/{library_id}/samples",
    response_model=list[MaterialSampleResponse],
    response_model_by_alias=True,
)
def list_library_samples(
    library_id: str,
    limit: int = Query(default=50, ge=1, le=200),
):
    """列出指定素材库的前 N 条素材样本（前端浏览区）。"""
    try:
        samples = material_service().list_material_samples(library_id, limit=limit)
    except KeyError as exc:
        return _coded_error(404, "RESOURCE_NOT_FOUND", str(exc))
    return [
        MaterialSampleResponse(
            id=s.id,
            libraryId=s.library_id,
            type=s.type,
            text=s.text,
            category=s.category,
            subcategory=s.subcategory,
            usage=s.usage,
            examples=s.examples,
            score=s.score,
            copyRisk=s.copy_risk,
            sourceType=s.source_type,
            painPoints=s.pain_points,
            isStarred=s.is_starred,
        )
        for s in samples
    ]


@router.post(
    "/extract-from-source/preview",
    response_model=SourceExtractPreviewResponse,
    response_model_by_alias=True,
)
async def preview_extract_from_source(
    file: UploadFile | None = File(default=None),
    textContent: str | None = Form(default=None),
    text_content: str | None = Form(default=None),
    mode: str = Form(default="rule"),
    extractStyle: bool | None = Form(default=None),
    extract_style: bool = Form(default=True),
    extractMaterials: bool | None = Form(default=None),
    extract_materials: bool = Form(default=True),
    name: str | None = Form(default=None),
    sourceWork: str | None = Form(default=None),
    source_work: str | None = Form(default=None),
    projectId: str | None = Form(default=None),
    project_id: str | None = Form(default=None),
) -> SourceExtractPreviewResponse:
    """M3-1 Step 1：上传 .txt/.md/.docx（流式 ≤10MB）或粘贴样章（≥150 字），双提炼风格包与 6 类文笔素材预览。"""
    eff_text = textContent if textContent is not None else text_content
    eff_extract_style = extractStyle if extractStyle is not None else extract_style
    eff_extract_materials = extractMaterials if extractMaterials is not None else extract_materials
    eff_source_work = sourceWork if sourceWork is not None else source_work
    eff_project_id = (projectId if projectId is not None else project_id) or None

    if file is not None and (file.filename or "").strip():
        try:
            tmp_path, _size = await save_upload_streaming(
                file,
                allowed_exts=(".txt", ".md", ".docx"),
                invalid_type_detail="仅支持上传 .txt、.md 或 .docx 格式的参考原文。",
            )
        except UploadValidationError as exc:
            if exc.code == "UPLOAD_EMPTY_FILE":
                raise SourceTextTooShortError() from exc
            return exc.to_response()  # type: ignore[return-value]

        try:
            raw_bytes = tmp_path.read_bytes()
        finally:
            tmp_path.unlink(missing_ok=True)

        return source_extract_service().preview(
            file_bytes=raw_bytes,
            filename=file.filename or "source.txt",
            mode=mode,
            extract_style=eff_extract_style,
            extract_materials=eff_extract_materials,
            name=name,
            source_work=eff_source_work,
            project_id=eff_project_id,
        )

    return source_extract_service().preview(
        text_content=eff_text,
        mode=mode,
        extract_style=eff_extract_style,
        extract_materials=eff_extract_materials,
        name=name,
        source_work=eff_source_work,
        project_id=eff_project_id,
    )


@router.post(
    "/extract-from-source/commit",
    response_model=SourceExtractCommitResponse,
    response_model_by_alias=True,
)
def commit_extract_from_source(
    request: SourceExtractCommitRequest,
) -> SourceExtractCommitResponse:
    """M3-1 Step 2：确认筛选结果入库风格包与素材库，可选自动绑定并激活至当前书稿。"""
    if request.project_id:
        try:
            workspace_service().ensure_project(request.project_id)
        except KeyError:
            return _coded_error(404, "RESOURCE_NOT_FOUND", "目标项目不存在或无权访问。")  # type: ignore[return-value]
    return source_extract_service().commit(request)


@router.patch(
    "/items/{item_id}/star",
    response_model=MaterialStarResponse,
    response_model_by_alias=True,
)
def toggle_material_item_star(
    item_id: str,
    request: MaterialStarRequest,
) -> MaterialStarResponse:
    """P1 单条文笔素材星标置顶（检索加权 +8）。"""
    try:
        res = material_service().set_material_starred(item_id, request.starred)
    except KeyError as exc:
        return _coded_error(404, "RESOURCE_NOT_FOUND", str(exc))  # type: ignore[return-value]
    return MaterialStarResponse.model_validate(res)


@router.post("/search", response_model=MaterialSearchResponse, response_model_by_alias=True)
def search_materials(request: MaterialSearchRequest) -> MaterialSearchResponse:
    return material_service().search(request)


# ─── 项目级素材库关联（独立于 workspace_service，避免跨库写入） ─────────


@router.get(
    "/projects/{project_id}/libraries",
    response_model=list[MaterialLibraryResponse],
    response_model_by_alias=True,
)
def list_project_libraries(project_id: str) -> list[MaterialLibraryResponse]:
    """返回该项目关联的素材库列表。"""
    return material_service().list_libraries_for_project(project_id)


@router.post("/projects/{project_id}/libraries/{library_id}")
def link_project_library(project_id: str, library_id: str):
    try:
        material_service().link_project_library(project_id, library_id)
    except KeyError as exc:
        return _coded_error(404, "RESOURCE_NOT_FOUND", str(exc))
    return {"status": "linked"}


@router.delete("/projects/{project_id}/libraries/{library_id}")
def unlink_project_library(project_id: str, library_id: str) -> dict[str, str]:
    material_service().unlink_project_library(project_id, library_id)
    return {"status": "unlinked"}
