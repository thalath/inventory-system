import uuid
from dataclasses import dataclass
from decimal import Decimal

from fastapi import HTTPException, status
from sqlalchemy import select
from sqlalchemy.dialects.postgresql import insert as pg_insert
from sqlalchemy.orm import Session

from app.models.catalog import ProductVariant
from app.models.enums import (
    CatalogStatus,
    MovementType,
    ReasonCode,
    ReferenceType,
    UserRole,
)
from app.models.inventory import InventoryBalance, StockMovement
from app.models.location import Location
from app.models.user import User
from app.services.audit import AuditService
from app.services.mwa import calculate_mwa_cost, quantize_cost

_OVERRIDE_ROLES = frozenset({UserRole.ADMIN, UserRole.MANAGER})


@dataclass(frozen=True)
class MovementCommitResult:
    movement: StockMovement
    on_hand_qty: int
    unit_cost: Decimal


@dataclass(frozen=True)
class TransferCommitResult:
    transfer_group_id: uuid.UUID
    outbound_movement: StockMovement
    inbound_movement: StockMovement
    source_on_hand_qty: int
    dest_on_hand_qty: int
    unit_cost: Decimal


def _require_active_variant(
    db: Session,
    *,
    variant_id: uuid.UUID,
    for_update: bool = False,
) -> ProductVariant:
    stmt = select(ProductVariant).where(ProductVariant.id == variant_id)
    if for_update:
        stmt = stmt.with_for_update()
    variant = db.scalar(stmt)
    if variant is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail={
                "code": "VARIANT_NOT_FOUND",
                "message": "Product variant was not found.",
            },
        )
    if variant.status != CatalogStatus.ACTIVE:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail={
                "code": "VARIANT_ARCHIVED",
                "message": "Archived SKU variants cannot be used in stock movements.",
            },
        )
    return variant


def _require_active_location(db: Session, *, location_id: uuid.UUID) -> Location:
    location = db.get(Location, location_id)
    if location is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail={
                "code": "LOCATION_NOT_FOUND",
                "message": "Location was not found.",
            },
        )
    if not location.is_active:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail={
                "code": "LOCATION_INACTIVE",
                "message": "Inactive locations cannot be used in stock movements.",
            },
        )
    return location


def _ensure_balance_row(
    db: Session,
    *,
    variant_id: uuid.UUID,
    location_id: uuid.UUID,
) -> None:
    stmt = (
        pg_insert(InventoryBalance)
        .values(
            id=uuid.uuid4(),
            variant_id=variant_id,
            location_id=location_id,
            on_hand_qty=0,
            reorder_point=0,
        )
        .on_conflict_do_nothing(index_elements=["variant_id", "location_id"])
    )
    db.execute(stmt)


def _evaluate_negative_stock(
    *,
    actor: User,
    location: Location,
    current_qty: int,
    quantity_delta: int,
    allow_negative_override: bool,
    override_reason: str | None,
) -> tuple[bool, str | None]:
    if allow_negative_override and actor.role not in _OVERRIDE_ROLES:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail={
                "code": "NEGATIVE_OVERRIDE_FORBIDDEN",
                "message": "Only Managers and Admins may override negative stock.",
            },
        )

    new_qty = current_qty + quantity_delta
    if new_qty >= 0:
        return False, None

    if not allow_negative_override:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail={
                "code": "NEGATIVE_STOCK_BLOCKED",
                "message": (
                    f"Insufficient stock at {location.name} "
                    f"(on hand: {current_qty}, requested: {quantity_delta})."
                ),
                "details": {
                    "on_hand_qty": current_qty,
                    "requested_delta": quantity_delta,
                },
            },
        )

    cleaned_reason = (override_reason or "").strip()
    if not cleaned_reason:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail={
                "code": "OVERRIDE_REASON_REQUIRED",
                "message": "A non-empty override_reason is required for negative stock overrides.",
            },
        )

    return True, cleaned_reason


class LedgerService:
    """Transactional stock ledger engine enforcing row locks, MWA costing, and audit logs."""

    @staticmethod
    def receive(
        db: Session,
        *,
        actor: User,
        variant_id: uuid.UUID,
        location_id: uuid.UUID,
        quantity: int,
        unit_cost: Decimal | None = None,
        notes: str | None = None,
        reference_type: ReferenceType = ReferenceType.MANUAL,
        reference_id: str | None = None,
    ) -> MovementCommitResult:
        if quantity <= 0:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail={
                    "code": "INVALID_QUANTITY",
                    "message": "Receive quantity must be greater than zero.",
                },
            )
        if unit_cost is not None and unit_cost < Decimal("0"):
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail={
                    "code": "INVALID_UNIT_COST",
                    "message": "Unit cost must be non-negative.",
                },
            )

        location = _require_active_location(db, location_id=location_id)
        variant = _require_active_variant(db, variant_id=variant_id, for_update=True)
        _ensure_balance_row(db, variant_id=variant.id, location_id=location.id)

        locked_balances = db.scalars(
            select(InventoryBalance)
            .where(InventoryBalance.variant_id == variant.id)
            .order_by(InventoryBalance.location_id.asc())
            .with_for_update()
        ).all()

        target_balance = next(b for b in locked_balances if b.location_id == location.id)
        previous_qty = target_balance.on_hand_qty
        previous_unit_cost = variant.unit_cost
        global_on_hand_before = sum(b.on_hand_qty for b in locked_balances)

        receipt_cost = quantize_cost(unit_cost if unit_cost is not None else variant.unit_cost)
        new_unit_cost = calculate_mwa_cost(
            current_total_qty=global_on_hand_before,
            current_unit_cost=previous_unit_cost,
            received_qty=quantity,
            received_unit_cost=receipt_cost,
        )

        new_qty = previous_qty + quantity
        target_balance.on_hand_qty = new_qty
        variant.unit_cost = new_unit_cost

        movement = StockMovement(
            variant_id=variant.id,
            location_id=location.id,
            movement_type=MovementType.RECEIVE,
            quantity_delta=quantity,
            balance_after=new_qty,
            unit_cost_snapshot=receipt_cost,
            notes=notes.strip() if notes else None,
            reference_type=reference_type,
            reference_id=reference_id.strip() if reference_id else None,
            created_by=actor.id,
        )
        db.add(movement)
        db.flush()

        AuditService.log(
            db,
            actor_user_id=actor.id,
            action="STOCK_RECEIVE",
            entity_type="stock_movement",
            entity_id=str(movement.id),
            before={
                "on_hand_qty": previous_qty,
                "unit_cost": str(previous_unit_cost),
            },
            after={
                "on_hand_qty": new_qty,
                "unit_cost": str(new_unit_cost),
                "quantity_delta": quantity,
                "unit_cost_snapshot": str(receipt_cost),
            },
            metadata={
                "variant_id": str(variant.id),
                "location_id": str(location.id),
                "reference_type": reference_type.value,
                "reference_id": movement.reference_id,
            },
        )

        return MovementCommitResult(
            movement=movement,
            on_hand_qty=new_qty,
            unit_cost=new_unit_cost,
        )

    @staticmethod
    def deduct(
        db: Session,
        *,
        actor: User,
        variant_id: uuid.UUID,
        location_id: uuid.UUID,
        quantity: int,
        notes: str | None = None,
        reference_type: ReferenceType = ReferenceType.MANUAL,
        reference_id: str | None = None,
        allow_negative_override: bool = False,
        override_reason: str | None = None,
    ) -> MovementCommitResult:
        if quantity <= 0:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail={
                    "code": "INVALID_QUANTITY",
                    "message": "Deduction quantity must be greater than zero.",
                },
            )

        location = _require_active_location(db, location_id=location_id)
        variant = _require_active_variant(db, variant_id=variant_id, for_update=False)
        _ensure_balance_row(db, variant_id=variant.id, location_id=location.id)

        target_balance = db.scalar(
            select(InventoryBalance)
            .where(
                InventoryBalance.variant_id == variant.id,
                InventoryBalance.location_id == location.id,
            )
            .with_for_update()
        )
        assert target_balance is not None

        delta = -quantity
        previous_qty = target_balance.on_hand_qty
        is_override, cleaned_override_reason = _evaluate_negative_stock(
            actor=actor,
            location=location,
            current_qty=previous_qty,
            quantity_delta=delta,
            allow_negative_override=allow_negative_override,
            override_reason=override_reason,
        )

        new_qty = previous_qty + delta
        target_balance.on_hand_qty = new_qty

        movement = StockMovement(
            variant_id=variant.id,
            location_id=location.id,
            movement_type=MovementType.DEDUCT,
            quantity_delta=delta,
            balance_after=new_qty,
            unit_cost_snapshot=variant.unit_cost,
            notes=notes.strip() if notes else None,
            reference_type=reference_type,
            reference_id=reference_id.strip() if reference_id else None,
            is_negative_override=is_override,
            override_reason=cleaned_override_reason,
            created_by=actor.id,
        )
        db.add(movement)
        db.flush()

        AuditService.log(
            db,
            actor_user_id=actor.id,
            action="STOCK_DEDUCT",
            entity_type="stock_movement",
            entity_id=str(movement.id),
            before={"on_hand_qty": previous_qty},
            after={
                "on_hand_qty": new_qty,
                "quantity_delta": delta,
                "unit_cost_snapshot": str(variant.unit_cost),
                "is_negative_override": is_override,
                "override_reason": cleaned_override_reason,
            },
            metadata={
                "variant_id": str(variant.id),
                "location_id": str(location.id),
                "reference_type": reference_type.value,
                "reference_id": movement.reference_id,
            },
        )

        return MovementCommitResult(
            movement=movement,
            on_hand_qty=new_qty,
            unit_cost=variant.unit_cost,
        )

    @staticmethod
    def adjust(
        db: Session,
        *,
        actor: User,
        variant_id: uuid.UUID,
        location_id: uuid.UUID,
        quantity_delta: int,
        reason_code: ReasonCode,
        notes: str,
        allow_negative_override: bool = False,
        override_reason: str | None = None,
    ) -> MovementCommitResult:
        if actor.role not in _OVERRIDE_ROLES:
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail={
                    "code": "FORBIDDEN",
                    "message": "Only Managers and Admins may log manual adjustments.",
                },
            )
        if quantity_delta == 0:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail={
                    "code": "INVALID_QUANTITY",
                    "message": "Adjustment quantity_delta must not be zero.",
                },
            )
        cleaned_notes = notes.strip()
        if not cleaned_notes:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail={
                    "code": "ADJUST_NOTES_REQUIRED",
                    "message": "Manual adjustments require a non-empty note.",
                },
            )

        location = _require_active_location(db, location_id=location_id)
        variant = _require_active_variant(db, variant_id=variant_id, for_update=False)
        _ensure_balance_row(db, variant_id=variant.id, location_id=location.id)

        target_balance = db.scalar(
            select(InventoryBalance)
            .where(
                InventoryBalance.variant_id == variant.id,
                InventoryBalance.location_id == location.id,
            )
            .with_for_update()
        )
        assert target_balance is not None

        previous_qty = target_balance.on_hand_qty
        is_override, cleaned_override_reason = _evaluate_negative_stock(
            actor=actor,
            location=location,
            current_qty=previous_qty,
            quantity_delta=quantity_delta,
            allow_negative_override=allow_negative_override,
            override_reason=override_reason,
        )

        new_qty = previous_qty + quantity_delta
        target_balance.on_hand_qty = new_qty

        movement = StockMovement(
            variant_id=variant.id,
            location_id=location.id,
            movement_type=MovementType.ADJUST,
            quantity_delta=quantity_delta,
            balance_after=new_qty,
            unit_cost_snapshot=variant.unit_cost,
            reason_code=reason_code,
            notes=cleaned_notes,
            reference_type=ReferenceType.MANUAL,
            is_negative_override=is_override,
            override_reason=cleaned_override_reason,
            created_by=actor.id,
        )
        db.add(movement)
        db.flush()

        AuditService.log(
            db,
            actor_user_id=actor.id,
            action="STOCK_ADJUST",
            entity_type="stock_movement",
            entity_id=str(movement.id),
            before={"on_hand_qty": previous_qty},
            after={
                "on_hand_qty": new_qty,
                "quantity_delta": quantity_delta,
                "reason_code": reason_code.value,
                "notes": cleaned_notes,
                "is_negative_override": is_override,
                "override_reason": cleaned_override_reason,
            },
            metadata={
                "variant_id": str(variant.id),
                "location_id": str(location.id),
            },
        )

        return MovementCommitResult(
            movement=movement,
            on_hand_qty=new_qty,
            unit_cost=variant.unit_cost,
        )

    @staticmethod
    def transfer(
        db: Session,
        *,
        actor: User,
        variant_id: uuid.UUID,
        source_location_id: uuid.UUID,
        dest_location_id: uuid.UUID,
        quantity: int,
        notes: str | None = None,
        allow_negative_override: bool = False,
        override_reason: str | None = None,
    ) -> TransferCommitResult:
        if quantity <= 0:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail={
                    "code": "INVALID_QUANTITY",
                    "message": "Transfer quantity must be greater than zero.",
                },
            )
        if source_location_id == dest_location_id:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail={
                    "code": "SAME_LOCATION_TRANSFER",
                    "message": "Source and destination locations must be different.",
                },
            )

        source_loc = _require_active_location(db, location_id=source_location_id)
        dest_loc = _require_active_location(db, location_id=dest_location_id)
        variant = _require_active_variant(db, variant_id=variant_id, for_update=False)

        # Deterministic UUID ascending lock order prevents AB-BA deadlocks
        ordered_loc_ids = sorted([source_loc.id, dest_loc.id])
        for loc_id in ordered_loc_ids:
            _ensure_balance_row(db, variant_id=variant.id, location_id=loc_id)

        locked_balances = db.scalars(
            select(InventoryBalance)
            .where(
                InventoryBalance.variant_id == variant.id,
                InventoryBalance.location_id.in_(ordered_loc_ids),
            )
            .order_by(InventoryBalance.location_id.asc())
            .with_for_update()
        ).all()
        balances_by_loc = {bal.location_id: bal for bal in locked_balances}
        source_balance = balances_by_loc[source_loc.id]
        dest_balance = balances_by_loc[dest_loc.id]

        source_before = source_balance.on_hand_qty
        dest_before = dest_balance.on_hand_qty

        is_override, cleaned_override_reason = _evaluate_negative_stock(
            actor=actor,
            location=source_loc,
            current_qty=source_before,
            quantity_delta=-quantity,
            allow_negative_override=allow_negative_override,
            override_reason=override_reason,
        )

        source_after = source_before - quantity
        dest_after = dest_before + quantity
        source_balance.on_hand_qty = source_after
        dest_balance.on_hand_qty = dest_after

        transfer_group_id = uuid.uuid4()
        cleaned_notes = notes.strip() if notes else None

        outbound = StockMovement(
            variant_id=variant.id,
            location_id=source_loc.id,
            movement_type=MovementType.TRANSFER_OUT,
            quantity_delta=-quantity,
            balance_after=source_after,
            unit_cost_snapshot=variant.unit_cost,
            notes=cleaned_notes,
            reference_type=ReferenceType.TRANSFER,
            reference_id=str(transfer_group_id),
            transfer_group_id=transfer_group_id,
            is_negative_override=is_override,
            override_reason=cleaned_override_reason,
            created_by=actor.id,
        )
        inbound = StockMovement(
            variant_id=variant.id,
            location_id=dest_loc.id,
            movement_type=MovementType.TRANSFER_IN,
            quantity_delta=quantity,
            balance_after=dest_after,
            unit_cost_snapshot=variant.unit_cost,
            notes=cleaned_notes,
            reference_type=ReferenceType.TRANSFER,
            reference_id=str(transfer_group_id),
            transfer_group_id=transfer_group_id,
            is_negative_override=False,
            override_reason=None,
            created_by=actor.id,
        )
        db.add_all([outbound, inbound])
        db.flush()

        AuditService.log(
            db,
            actor_user_id=actor.id,
            action="STOCK_TRANSFER",
            entity_type="stock_transfer",
            entity_id=str(transfer_group_id),
            before={
                "source_on_hand_qty": source_before,
                "dest_on_hand_qty": dest_before,
            },
            after={
                "source_on_hand_qty": source_after,
                "dest_on_hand_qty": dest_after,
                "quantity": quantity,
                "is_negative_override": is_override,
                "override_reason": cleaned_override_reason,
            },
            metadata={
                "variant_id": str(variant.id),
                "source_location_id": str(source_loc.id),
                "dest_location_id": str(dest_loc.id),
                "outbound_movement_id": str(outbound.id),
                "inbound_movement_id": str(inbound.id),
            },
        )

        return TransferCommitResult(
            transfer_group_id=transfer_group_id,
            outbound_movement=outbound,
            inbound_movement=inbound,
            source_on_hand_qty=source_after,
            dest_on_hand_qty=dest_after,
            unit_cost=variant.unit_cost,
        )
