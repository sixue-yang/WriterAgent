"""REST API router for engineering Style Profiles, binding, and 0-token de-AI scanning."""

from __future__ import annotations

from fastapi import APIRouter, File, Form, HTTPException, Query, UploadFile
from pydantic import BaseModel, ConfigDict, Field

from ..deps import style_service, workspace_service

router = APIRouter(prefix="/api/styles", tags=["styles"])


class ExtractStyleRequest(BaseModel):
    model_config = ConfigDict(populate_by_name=True)

    project_id: str | None = Field(default=None, alias="projectId")
    name: str = Field(default="")
    source_work: str = Field(default="", alias="sourceWork")
    author_tag: str = Field(default="", alias="authorTag")
    description: str = Field(default="")
    sample_text: str = Field(alias="sampleText")
    bind_to_project: bool = Field(default=True, alias="bindToProject")
    use_llm: bool = Field(default=True, alias="useLlm")


class ScanStyleRequest(BaseModel):
    model_config = ConfigDict(populate_by_name=True)

    project_id: str | None = Field(default=None, alias="projectId")
    chapter_id: str | None = Field(default=None, alias="chapterId")
    profile_id: str | None = Field(default=None, alias="profileId")
    text: str = Field(default="")


@router.get("/profiles")
def list_profiles():
    return style_service().list_profiles()


@router.get("/profiles/{profile_id}")
def get_profile(profile_id: str, limit: int = Query(default=30, ge=1, le=120)):
    try:
        return style_service().get_profile(profile_id, include_exemplars=True, exemplar_limit=limit)
    except KeyError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc


@router.post("/extract")
def extract_profile(req: ExtractStyleRequest):
    try:
        return style_service().extract_profile(
            name=req.name,
            sample_text=req.sample_text,
            source_work=req.source_work,
            author_tag=req.author_tag,
            description=req.description,
            project_id=req.project_id,
            bind_to_project=req.bind_to_project,
            use_llm=req.use_llm,
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@router.post("/extract-upload")
async def extract_upload(
    file: UploadFile = File(...),
    name: str = Form(default=""),
    source_work: str = Form(default="", alias="sourceWork"),
    project_id: str = Form(default="", alias="projectId"),
    bind_to_project: bool = Form(default=True, alias="bindToProject"),
    use_llm: bool = Form(default=True, alias="useLlm"),
):
    raw = await file.read()
    if not raw:
        raise HTTPException(status_code=400, detail="上传文件为空")
    try:
        text = raw.decode("utf-8")
    except UnicodeDecodeError:
        text = raw.decode("gb18030", errors="replace")

    stem = (file.filename or "作品样章").rsplit(".", 1)[0]
    try:
        return style_service().extract_profile(
            name=name.strip() or stem,
            source_work=source_work.strip() or stem,
            sample_text=text,
            project_id=project_id.strip() or None,
            bind_to_project=bind_to_project,
            use_llm=use_llm,
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@router.delete("/profiles/{profile_id}")
def delete_profile(profile_id: str):
    try:
        style_service().delete_profile(profile_id)
        return {"status": "deleted"}
    except KeyError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc


@router.get("/projects/{project_id}/binding")
def get_binding(project_id: str):
    return {"binding": style_service().get_project_binding(project_id)}


@router.post("/projects/{project_id}/bind/{profile_id}")
def bind_style(project_id: str, profile_id: str):
    try:
        return style_service().bind_project_style(project_id, profile_id, enabled=True)
    except KeyError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc


@router.delete("/projects/{project_id}/bind")
def unbind_style(project_id: str):
    style_service().unbind_project_style(project_id)
    return {"status": "unbound"}


@router.post("/scan")
def scan_deai(req: ScanStyleRequest):
    text = (req.text or "").strip()
    if not text and req.project_id and req.chapter_id:
        try:
            ch = workspace_service().get_chapter(req.project_id, req.chapter_id)
            text = ch.content or ""
        except KeyError as exc:
            raise HTTPException(status_code=404, detail=str(exc)) from exc
    if not text:
        raise HTTPException(status_code=400, detail="待检测文本为空")
    return style_service().scan_text(text, project_id=req.project_id, profile_id=req.profile_id)
