from dataclasses import dataclass
from datetime import UTC, datetime, timedelta

from fastapi import HTTPException, status
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.core.config import settings
from app.core.security import (
    create_access_token,
    generate_refresh_token,
    hash_refresh_token,
    verify_password,
)
from app.models.user import RefreshToken, User


@dataclass(frozen=True)
class IssuedSession:
    user: User
    access_token: str
    expires_in: int
    refresh_token: str


class AuthService:
    @staticmethod
    def authenticate(db: Session, *, email: str, password: str) -> User:
        normalized_email = email.strip().lower()
        user = db.scalar(select(User).where(func.lower(User.email) == normalized_email))
        if user is None or not user.is_active or not verify_password(password, user.password_hash):
            raise HTTPException(
                status_code=status.HTTP_401_UNAUTHORIZED,
                detail={
                    "code": "INVALID_CREDENTIALS",
                    "message": "Invalid email or password.",
                },
            )
        return user

    @staticmethod
    def create_session(
        db: Session,
        *,
        user: User,
        user_agent: str | None = None,
    ) -> IssuedSession:
        raw_refresh_token = generate_refresh_token()
        expires_at = datetime.now(UTC) + timedelta(days=settings.REFRESH_TOKEN_EXPIRE_DAYS)
        db.add(
            RefreshToken(
                user_id=user.id,
                token_hash=hash_refresh_token(raw_refresh_token),
                expires_at=expires_at,
                user_agent=user_agent,
            )
        )
        db.flush()

        access_token, expires_in = create_access_token(user.id, user.role)
        return IssuedSession(
            user=user,
            access_token=access_token,
            expires_in=expires_in,
            refresh_token=raw_refresh_token,
        )

    @staticmethod
    def refresh_session(
        db: Session,
        *,
        raw_refresh_token: str,
        user_agent: str | None = None,
    ) -> IssuedSession:
        token_hash = hash_refresh_token(raw_refresh_token)
        stored_token = db.scalar(
            select(RefreshToken)
            .where(RefreshToken.token_hash == token_hash)
            .with_for_update()
        )

        now = datetime.now(UTC)
        if (
            stored_token is None
            or stored_token.revoked_at is not None
            or stored_token.expires_at <= now
        ):
            raise HTTPException(
                status_code=status.HTTP_401_UNAUTHORIZED,
                detail={
                    "code": "INVALID_REFRESH_TOKEN",
                    "message": "Refresh token is invalid, expired, or revoked.",
                },
            )

        user = db.get(User, stored_token.user_id)
        if user is None or not user.is_active:
            stored_token.revoked_at = now
            db.flush()
            raise HTTPException(
                status_code=status.HTTP_401_UNAUTHORIZED,
                detail={
                    "code": "USER_INACTIVE",
                    "message": "User account is unavailable or inactive.",
                },
            )

        stored_token.revoked_at = now
        db.flush()
        return AuthService.create_session(db, user=user, user_agent=user_agent)

    @staticmethod
    def revoke_session(db: Session, *, raw_refresh_token: str | None) -> None:
        if not raw_refresh_token:
            return
        token_hash = hash_refresh_token(raw_refresh_token)
        stored_token = db.scalar(
            select(RefreshToken)
            .where(RefreshToken.token_hash == token_hash)
            .with_for_update()
        )
        if stored_token is not None and stored_token.revoked_at is None:
            stored_token.revoked_at = datetime.now(UTC)
            db.flush()
