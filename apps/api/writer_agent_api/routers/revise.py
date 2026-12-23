from __future__ import annotations

from fastapi import APIRouter

from ..deps import revision_service
from ..schemas import ReviseRequest, ReviseResponse

router = APIRouter(prefix="/api", tags=["revise"])


@router.post("/revise", response_model=ReviseResponse, response_model_by_alias=True)
def revise_text(request: ReviseRequest) -> ReviseResponse:
    return revision_service().revise(request)
