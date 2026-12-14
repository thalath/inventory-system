import uuid
from dataclasses import dataclass
from typing import Any

from fastapi import HTTPException, status
from sqlalchemy import text
from sqlalchemy.orm import Session

from app.models.audit import IdempotencyKey


@dataclass(frozen=True)
class StoredIdempotencyResponse:
    status_code: int
    body: dict[str, Any]


class IdempotencyService:
    """Persists and replays HTTP responses keyed by Idempotency-Key within a transaction."""

    @staticmethod
    def lookup(
        db: Session,
        *,
        key: str,
        user_id: uuid.UUID,
        endpoint: str,
    ) -> StoredIdempotencyResponse | None:
        cleaned_key = key.strip()
        if not cleaned_key:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail={
                    "code": "INVALID_IDEMPOTENCY_KEY",
                    "message": "Idempotency-Key header must not be blank.",
                },
            )

        db.execute(
            text("SELECT pg_advisory_xact_lock(hashtext(:key))"),
            {"key": cleaned_key},
        )
        existing = db.get(IdempotencyKey, cleaned_key)
        if existing is None:
            return None

        if existing.user_id != user_id or existing.endpoint != endpoint:
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail={
                    "code": "IDEMPOTENCY_KEY_CONFLICT",
                    "message": "Idempotency-Key was already used for a different request.",
                },
            )

        return StoredIdempotencyResponse(
            status_code=existing.response_status,
            body=dict(existing.response_body),
        )

    @staticmethod
    def store(
        db: Session,
        *,
        key: str,
        user_id: uuid.UUID,
        endpoint: str,
        status_code: int,
        body: dict[str, Any],
    ) -> None:
        db.add(
            IdempotencyKey(
                key=key.strip(),
                user_id=user_id,
                endpoint=endpoint,
                response_status=status_code,
                response_body=body,
            )
        )
        db.flush()
