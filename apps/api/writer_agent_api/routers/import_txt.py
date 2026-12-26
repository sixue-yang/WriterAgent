"""REST API router for legacy .txt novel auto-split import (v1.2 M2-4 / B-05 / AC-23)."""

from __future__ import annotations

import logging

from fastapi import APIRouter, File, Form, UploadFile

from ..deps import txt_import_service
from ..schemas import TxtImportCommitRequest, TxtImportPreviewResponse, WorkspaceResponse
from ..services.txt_import_service import ImportEmptyFileError
from .materials import UploadValidationError, save_upload_streaming

logger = logging.getLogger(__name__)
router = APIRouter(prefix="/api", tags=["import"])


@router.post(
    "/projects/import-txt/preview",
    response_model=TxtImportPreviewResponse,
    response_model_by_alias=True,
)
async def preview_import_txt(
    file: UploadFile = File(...),
    fallbackSplitChars: int | None = Form(default=None),
    fallback_split_chars: int = Form(default=3000),
) -> TxtImportPreviewResponse:
    """Step 1：流式校验 ≤10MB `.txt` 并探测编码与分卷分章预览（不落库、不调用 LLM）。"""
    try:
        tmp_path, _size = await save_upload_streaming(
            file,
            allowed_exts=(".txt",),
            invalid_type_detail="仅支持上传 .txt 纯文本小说文件。",
        )
    except UploadValidationError as exc:
        if exc.code == "UPLOAD_EMPTY_FILE":
            raise ImportEmptyFileError() from exc
        return exc.to_response()  # type: ignore[return-value]

    split_chars = fallbackSplitChars if fallbackSplitChars is not None else fallback_split_chars
    try:
        raw_bytes = tmp_path.read_bytes()
    finally:
        tmp_path.unlink(missing_ok=True)

    return txt_import_service().preview_txt(
        raw_bytes,
        filename=file.filename or "import.txt",
        fallback_split_chars=max(0, int(split_chars)),
    )


@router.post(
    "/projects/import-txt/commit",
    response_model=WorkspaceResponse,
    response_model_by_alias=True,
)
def commit_import_txt(request: TxtImportCommitRequest) -> WorkspaceResponse:
    """Step 2：单事务 atomic_write 建书建卷建章（草稿入库，严禁触发批量 LLM 摘要）。"""
    return txt_import_service().commit_import(request)
