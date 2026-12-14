import uuid
from collections.abc import Callable
from typing import Annotated, Any

from fastapi import APIRouter, Depends, Header, status
from fastapi.responses import JSONResponse
from pydantic import BaseModel
from sqlalchemy.orm import Session

from app.core.db import get_db
from app.core.deps import require_roles
from app.models.enums import UserRole
from app.models.user import User
from app.schemas.health import ErrorResponse
from app.schemas.movements import (
    AdjustRequest,
    DeductRequest,
    MovementDetail,
    MovementResultResponse,
    ReceiveRequest,
    TransferRequest,
    TransferResultResponse,
)
from app.services.idempotency import IdempotencyService
from app.services.ledger import LedgerService

router = APIRouter(prefix="/movements", tags=["movements"])

_MOVEMENT_ERROR_RESPONSES: dict[int | str, dict[str, Any]] = {
    400: {"model": ErrorResponse},
    401: {"model": ErrorResponse},
    403: {"model": ErrorResponse},
    404: {"model": ErrorResponse},
    409: {"model": ErrorResponse},
}


def _execute_idempotent(
    db: Session,
    *,
    user_id: uuid.UUID,
    endpoint: str,
    idempotency_key: str | None,
    execute: Callable[[], BaseModel],
) -> JSONResponse:
    if idempotency_key is not None:
        cached = IdempotencyService.lookup(
            db,
            key=idempotency_key,
            user_id=user_id,
            endpoint=endpoint,
        )
        if cached is not None:
            return JSONResponse(status_code=cached.status_code, content=cached.body)

    response_model = execute()
    body = response_model.model_dump(mode="json")

    if idempotency_key is not None:
        IdempotencyService.store(
            db,
            key=idempotency_key,
            user_id=user_id,
            endpoint=endpoint,
            status_code=status.HTTP_201_CREATED,
            body=body,
        )

    db.commit()
    return JSONResponse(status_code=status.HTTP_201_CREATED, content=body)


@router.post(
    "/receive",
    status_code=status.HTTP_201_CREATED,
    response_model=MovementResultResponse,
    responses=_MOVEMENT_ERROR_RESPONSES,
)
def receive_stock(
    payload: ReceiveRequest,
    current_user: Annotated[
        User,
        Depends(require_roles(UserRole.ADMIN, UserRole.MANAGER, UserRole.STAFF)),
    ],
    db: Annotated[Session, Depends(get_db)],
    idempotency_key: Annotated[str | None, Header(alias="Idempotency-Key")] = None,
) -> JSONResponse:
    def _run() -> MovementResultResponse:
        result = LedgerService.receive(
            db,
            actor=current_user,
            variant_id=payload.variant_id,
            location_id=payload.location_id,
            quantity=payload.quantity,
            unit_cost=payload.unit_cost,
            notes=payload.notes,
            reference_id=payload.reference_id,
        )
        return MovementResultResponse(
            movement=MovementDetail.model_validate(result.movement),
            on_hand_qty=result.on_hand_qty,
            unit_cost=result.unit_cost,
        )

    return _execute_idempotent(
        db,
        user_id=current_user.id,
        endpoint="POST /api/v1/movements/receive",
        idempotency_key=idempotency_key,
        execute=_run,
    )


@router.post(
    "/deduct",
    status_code=status.HTTP_201_CREATED,
    response_model=MovementResultResponse,
    responses=_MOVEMENT_ERROR_RESPONSES,
)
def deduct_stock(
    payload: DeductRequest,
    current_user: Annotated[
        User,
        Depends(require_roles(UserRole.ADMIN, UserRole.MANAGER, UserRole.STAFF)),
    ],
    db: Annotated[Session, Depends(get_db)],
    idempotency_key: Annotated[str | None, Header(alias="Idempotency-Key")] = None,
) -> JSONResponse:
    def _run() -> MovementResultResponse:
        result = LedgerService.deduct(
            db,
            actor=current_user,
            variant_id=payload.variant_id,
            location_id=payload.location_id,
            quantity=payload.quantity,
            notes=payload.notes,
            reference_id=payload.reference_id,
            allow_negative_override=payload.allow_negative_override,
            override_reason=payload.override_reason,
        )
        return MovementResultResponse(
            movement=MovementDetail.model_validate(result.movement),
            on_hand_qty=result.on_hand_qty,
            unit_cost=result.unit_cost,
        )

    return _execute_idempotent(
        db,
        user_id=current_user.id,
        endpoint="POST /api/v1/movements/deduct",
        idempotency_key=idempotency_key,
        execute=_run,
    )


@router.post(
    "/adjust",
    status_code=status.HTTP_201_CREATED,
    response_model=MovementResultResponse,
    responses=_MOVEMENT_ERROR_RESPONSES,
)
def adjust_stock(
    payload: AdjustRequest,
    current_user: Annotated[
        User,
        Depends(require_roles(UserRole.ADMIN, UserRole.MANAGER)),
    ],
    db: Annotated[Session, Depends(get_db)],
    idempotency_key: Annotated[str | None, Header(alias="Idempotency-Key")] = None,
) -> JSONResponse:
    def _run() -> MovementResultResponse:
        result = LedgerService.adjust(
            db,
            actor=current_user,
            variant_id=payload.variant_id,
            location_id=payload.location_id,
            quantity_delta=payload.quantity_delta,
            reason_code=payload.reason_code,
            notes=payload.notes,
            allow_negative_override=payload.allow_negative_override,
            override_reason=payload.override_reason,
        )
        return MovementResultResponse(
            movement=MovementDetail.model_validate(result.movement),
            on_hand_qty=result.on_hand_qty,
            unit_cost=result.unit_cost,
        )

    return _execute_idempotent(
        db,
        user_id=current_user.id,
        endpoint="POST /api/v1/movements/adjust",
        idempotency_key=idempotency_key,
        execute=_run,
    )


@router.post(
    "/transfer",
    status_code=status.HTTP_201_CREATED,
    response_model=TransferResultResponse,
    responses=_MOVEMENT_ERROR_RESPONSES,
)
def transfer_stock(
    payload: TransferRequest,
    current_user: Annotated[
        User,
        Depends(require_roles(UserRole.ADMIN, UserRole.MANAGER, UserRole.STAFF)),
    ],
    db: Annotated[Session, Depends(get_db)],
    idempotency_key: Annotated[str | None, Header(alias="Idempotency-Key")] = None,
) -> JSONResponse:
    def _run() -> TransferResultResponse:
        result = LedgerService.transfer(
            db,
            actor=current_user,
            variant_id=payload.variant_id,
            source_location_id=payload.source_location_id,
            dest_location_id=payload.dest_location_id,
            quantity=payload.quantity,
            notes=payload.notes,
            allow_negative_override=payload.allow_negative_override,
            override_reason=payload.override_reason,
        )
        return TransferResultResponse(
            transfer_group_id=result.transfer_group_id,
            outbound_movement=MovementDetail.model_validate(result.outbound_movement),
            inbound_movement=MovementDetail.model_validate(result.inbound_movement),
            source_on_hand_qty=result.source_on_hand_qty,
            dest_on_hand_qty=result.dest_on_hand_qty,
            unit_cost=result.unit_cost,
        )

    return _execute_idempotent(
        db,
        user_id=current_user.id,
        endpoint="POST /api/v1/movements/transfer",
        idempotency_key=idempotency_key,
        execute=_run,
    )
