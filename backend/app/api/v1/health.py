from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException, status
from sqlalchemy import select, text
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.orm import Session

from app.core.db import get_db
from app.models.org_settings import OrgSettings
from app.schemas.health import ErrorResponse, LivenessResponse, ReadinessResponse

router = APIRouter(prefix="/health", tags=["health"])


@router.get("/live", response_model=LivenessResponse)
def health_live() -> LivenessResponse:
    return LivenessResponse(status="ok")


@router.get(
    "/ready",
    response_model=ReadinessResponse,
    responses={
        status.HTTP_503_SERVICE_UNAVAILABLE: {
            "model": ErrorResponse,
            "description": "Database or organization settings not ready.",
        }
    },
)
def health_ready(db: Annotated[Session, Depends(get_db)]) -> ReadinessResponse:
    try:
        db.execute(text("SELECT 1"))
        org = db.scalar(select(OrgSettings).where(OrgSettings.id == 1))
    except SQLAlchemyError as exc:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail={
                "code": "DATABASE_UNAVAILABLE",
                "message": "Database readiness check failed.",
                "details": None,
            },
        ) from exc

    if org is None:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail={
                "code": "ORG_SETTINGS_MISSING",
                "message": "Organization settings are not initialized.",
                "details": None,
            },
        )

    return ReadinessResponse(
        status="ok",
        db="ok",
        org_name=org.org_name,
        base_currency=org.base_currency,
    )
