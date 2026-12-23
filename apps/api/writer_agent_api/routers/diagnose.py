from __future__ import annotations

from fastapi import APIRouter

from ..deps import diagnosis_service
from ..schemas import DiagnoseRequest, DiagnoseResponse

router = APIRouter(prefix="/api", tags=["diagnose"])


@router.post("/diagnose", response_model=DiagnoseResponse, response_model_by_alias=True)
def diagnose_text(request: DiagnoseRequest) -> DiagnoseResponse:
    return diagnosis_service().diagnose(request)
