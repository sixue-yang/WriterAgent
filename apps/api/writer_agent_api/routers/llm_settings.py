"""REST API router for runtime LLM API base, key, and model discovery."""

from __future__ import annotations

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel, ConfigDict, Field

from ..deps import dsh_runner, llm_settings_service

router = APIRouter(prefix="/api/llm", tags=["llm-settings"])


class LlmSettingsUpdateRequest(BaseModel):
    model_config = ConfigDict(populate_by_name=True)

    preset: str | None = None
    protocol: str | None = None
    base_url: str | None = Field(default=None, alias="baseUrl")
    model: str | None = None
    api_key: str | None = Field(default=None, alias="apiKey")
    clear_api_key: bool = Field(default=False, alias="clearApiKey")


class LlmModelsFetchRequest(BaseModel):
    model_config = ConfigDict(populate_by_name=True)

    preset: str | None = None
    protocol: str | None = None
    base_url: str | None = Field(default=None, alias="baseUrl")
    api_key: str | None = Field(default=None, alias="apiKey")


@router.get("/settings")
def get_llm_settings():
    data = llm_settings_service().get_public_settings()
    runner_status = dsh_runner().status()
    data["dshReady"] = runner_status.get("dshReady", False)
    data["mode"] = runner_status.get("mode", "live")
    return data


@router.put("/settings")
def update_llm_settings(request: LlmSettingsUpdateRequest):
    try:
        data = llm_settings_service().update_settings(
            preset=request.preset,
            protocol=request.protocol,
            base_url=request.base_url,
            model=request.model,
            api_key=request.api_key,
            clear_api_key=request.clear_api_key,
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    runner_status = dsh_runner().status()
    data["dshReady"] = runner_status.get("dshReady", False)
    data["mode"] = runner_status.get("mode", "live")
    return data


@router.post("/models")
def fetch_llm_models(request: LlmModelsFetchRequest | None = None):
    req = request or LlmModelsFetchRequest()
    try:
        return llm_settings_service().fetch_remote_models(
            preset=req.preset,
            protocol=req.protocol,
            base_url=req.base_url,
            api_key=req.api_key,
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
