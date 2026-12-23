from __future__ import annotations

from pathlib import Path

from fastapi import APIRouter, File, Form, HTTPException, Query, UploadFile

from ..deps import material_service, runtime_dir
from ..schemas import (
    MaterialImportPathRequest,
    MaterialImportTextRequest,
    MaterialLibraryResponse,
    MaterialSampleResponse,
    MaterialSearchRequest,
    MaterialSearchResponse,
)

router = APIRouter(prefix="/api/materials", tags=["materials"])


@router.get("/libraries", response_model=list[MaterialLibraryResponse], response_model_by_alias=True)
def list_libraries() -> list[MaterialLibraryResponse]:
    return material_service().list_libraries()


@router.delete("/libraries/{library_id}")
def delete_library(library_id: str) -> dict[str, str]:
    try:
        material_service().delete_library(library_id)
        return {"status": "deleted"}
    except KeyError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc


@router.post("/import-file-path", response_model=MaterialLibraryResponse, response_model_by_alias=True)
def import_file_path(request: MaterialImportPathRequest) -> MaterialLibraryResponse:
    try:
        return material_service().import_file_path(request.file_path, project_id=request.project_id)
    except FileNotFoundError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    except Exception as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@router.post("/import-upload", response_model=MaterialLibraryResponse, response_model_by_alias=True)
async def import_upload(
    file: UploadFile = File(...),
    project_id: str = Form(default="demo-project", alias="projectId"),
) -> MaterialLibraryResponse:
    if not file.filename or not file.filename.lower().endswith(".json"):
        raise HTTPException(status_code=400, detail="请上传蛙趣拼文导出的 JSON 素材包")

    upload_dir = runtime_dir() / "uploads"
    upload_dir.mkdir(parents=True, exist_ok=True)
    safe_name = Path(file.filename).name
    target = upload_dir / safe_name
    content = await file.read()
    if not content:
        raise HTTPException(status_code=400, detail="素材包文件为空")
    target.write_bytes(content)

    try:
        return material_service().import_file_path(str(target), project_id=project_id)
    except Exception as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@router.post("/import-text", response_model=MaterialLibraryResponse, response_model_by_alias=True)
def import_text(request: MaterialImportTextRequest) -> MaterialLibraryResponse:
    """把纯文本/Markdown 按句号换行切分成 sentence 素材入库。"""
    if not request.text_content.strip():
        raise HTTPException(status_code=400, detail="文本内容为空")
    try:
        return material_service().import_text_file(
            project_id=request.project_id,
            file_name=request.file_name or "粘贴文本.txt",
            text_content=request.text_content,
            library_name=request.library_name,
        )
    except Exception as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@router.get(
    "/libraries/{library_id}/samples",
    response_model=list[MaterialSampleResponse],
    response_model_by_alias=True,
)
def list_library_samples(
    library_id: str,
    limit: int = Query(default=50, ge=1, le=200),
) -> list[MaterialSampleResponse]:
    """列出指定素材库的前 N 条素材样本（前端浏览区）。"""
    try:
        samples = material_service().list_material_samples(library_id, limit=limit)
    except KeyError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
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
        )
        for s in samples
    ]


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
def link_project_library(project_id: str, library_id: str) -> dict[str, str]:
    try:
        material_service().link_project_library(project_id, library_id)
    except KeyError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    return {"status": "linked"}


@router.delete("/projects/{project_id}/libraries/{library_id}")
def unlink_project_library(project_id: str, library_id: str) -> dict[str, str]:
    material_service().unlink_project_library(project_id, library_id)
    return {"status": "unlinked"}
