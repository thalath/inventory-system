from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException, Request, Response, status
from sqlalchemy.orm import Session

from app.core.config import settings
from app.core.db import get_db
from app.core.deps import get_current_user
from app.models.user import User
from app.schemas.auth import (
    AuthTokenResponse,
    LoginRequest,
    LogoutResponse,
    UserMeResponse,
)
from app.services.auth import AuthService

router = APIRouter(prefix="/auth", tags=["auth"])

REFRESH_COOKIE_PATH = "/api/v1/auth"
CSRF_HEADER_NAME = "X-Requested-With"
CSRF_HEADER_VALUE = "IMS"


def _require_csrf_header(request: Request) -> None:
    if request.headers.get(CSRF_HEADER_NAME) != CSRF_HEADER_VALUE:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail={
                "code": "CSRF_HEADER_REQUIRED",
                "message": "Missing or invalid X-Requested-With header.",
            },
        )


def _set_refresh_cookie(response: Response, raw_token: str) -> None:
    response.set_cookie(
        key=settings.REFRESH_COOKIE_NAME,
        value=raw_token,
        httponly=True,
        secure=settings.COOKIE_SECURE,
        samesite="lax",
        path=REFRESH_COOKIE_PATH,
        max_age=settings.REFRESH_TOKEN_EXPIRE_DAYS * 86400,
    )


def _clear_refresh_cookie(response: Response) -> None:
    response.delete_cookie(
        key=settings.REFRESH_COOKIE_NAME,
        path=REFRESH_COOKIE_PATH,
        httponly=True,
        secure=settings.COOKIE_SECURE,
        samesite="lax",
    )


@router.post("/login", response_model=AuthTokenResponse)
def login(
    payload: LoginRequest,
    request: Request,
    response: Response,
    db: Annotated[Session, Depends(get_db)],
) -> AuthTokenResponse:
    user = AuthService.authenticate(db, email=str(payload.email), password=payload.password)
    issued = AuthService.create_session(
        db,
        user=user,
        user_agent=request.headers.get("user-agent"),
    )
    db.commit()
    _set_refresh_cookie(response, issued.refresh_token)
    return AuthTokenResponse(
        access_token=issued.access_token,
        expires_in=issued.expires_in,
        user=UserMeResponse.model_validate(issued.user),
    )


@router.post("/refresh", response_model=AuthTokenResponse)
def refresh(
    request: Request,
    response: Response,
    db: Annotated[Session, Depends(get_db)],
) -> AuthTokenResponse:
    _require_csrf_header(request)
    raw_refresh_token = request.cookies.get(settings.REFRESH_COOKIE_NAME)
    if not raw_refresh_token:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail={
                "code": "REFRESH_TOKEN_MISSING",
                "message": "Refresh token cookie is missing.",
            },
        )

    issued = AuthService.refresh_session(
        db,
        raw_refresh_token=raw_refresh_token,
        user_agent=request.headers.get("user-agent"),
    )
    db.commit()
    _set_refresh_cookie(response, issued.refresh_token)
    return AuthTokenResponse(
        access_token=issued.access_token,
        expires_in=issued.expires_in,
        user=UserMeResponse.model_validate(issued.user),
    )


@router.post("/logout", response_model=LogoutResponse)
def logout(
    request: Request,
    response: Response,
    db: Annotated[Session, Depends(get_db)],
) -> LogoutResponse:
    _require_csrf_header(request)
    raw_refresh_token = request.cookies.get(settings.REFRESH_COOKIE_NAME)
    AuthService.revoke_session(db, raw_refresh_token=raw_refresh_token)
    db.commit()
    _clear_refresh_cookie(response)
    return LogoutResponse()


@router.get("/me", response_model=UserMeResponse)
def me(
    current_user: Annotated[User, Depends(get_current_user)],
) -> UserMeResponse:
    return UserMeResponse.model_validate(current_user)
