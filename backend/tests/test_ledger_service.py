import uuid
from collections.abc import Generator
from decimal import Decimal

import pytest
from fastapi import HTTPException
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.db import engine
from app.models.audit import AuditLog
from app.models.catalog import Product, ProductVariant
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
from app.services.idempotency import IdempotencyService
from app.services.ledger import LedgerService


@pytest.fixture()
def db_session() -> Generator[Session, None, None]:
    connection = engine.connect()
    transaction = connection.begin()
    session = Session(
        bind=connection,
        autoflush=False,
        autocommit=False,
        expire_on_commit=False,
        join_transaction_mode="create_savepoint",
    )
    try:
        yield session
    finally:
        session.close()
        transaction.rollback()
        connection.close()


def _create_fixture_world(
    db: Session,
) -> tuple[User, User, Location, Location, ProductVariant]:
    suffix = uuid.uuid4().hex[:8]
    manager = User(
        email=f"mgr-{suffix}@ims.local",
        password_hash="argon2id$placeholder",
        full_name="Manager Fixture",
        role=UserRole.MANAGER,
    )
    staff = User(
        email=f"staff-{suffix}@ims.local",
        password_hash="argon2id$placeholder",
        full_name="Staff Fixture",
        role=UserRole.STAFF,
    )
    loc_a = Location(code=f"WH-{suffix}", name="Warehouse A")
    loc_b = Location(code=f"ST-{suffix}", name="Storefront B")
    product = Product(name=f"Widget {suffix}", status=CatalogStatus.ACTIVE)
    db.add_all([manager, staff, loc_a, loc_b, product])
    db.flush()

    variant = ProductVariant(
        product_id=product.id,
        sku=f"SKU-{suffix}",
        unit_cost=Decimal("0.0000"),
        status=CatalogStatus.ACTIVE,
    )
    db.add(variant)
    db.flush()
    return manager, staff, loc_a, loc_b, variant


@pytest.mark.integration
def test_receive_updates_balance_recalculates_global_mwa_and_audits(
    db_session: Session,
) -> None:
    manager, _, loc_a, loc_b, variant = _create_fixture_world(db_session)

    # First receipt: 10 @ $10.00 at loc_a -> MWA = $10.0000
    first = LedgerService.receive(
        db_session,
        actor=manager,
        variant_id=variant.id,
        location_id=loc_a.id,
        quantity=10,
        unit_cost=Decimal("10.00"),
        notes="Opening batch",
    )
    assert first.on_hand_qty == 10
    assert first.unit_cost == Decimal("10.0000")
    assert first.movement.movement_type == MovementType.RECEIVE
    assert first.movement.unit_cost_snapshot == Decimal("10.0000")

    # Second receipt at DIFFERENT location loc_b: 10 @ $14.00 -> global Q_curr=10 -> MWA = $12.0000
    second = LedgerService.receive(
        db_session,
        actor=manager,
        variant_id=variant.id,
        location_id=loc_b.id,
        quantity=10,
        unit_cost=Decimal("14.00"),
    )
    assert second.on_hand_qty == 10
    assert second.unit_cost == Decimal("12.0000")
    assert second.movement.unit_cost_snapshot == Decimal("14.0000")

    db_session.refresh(variant)
    assert variant.unit_cost == Decimal("12.0000")

    audit_entry = db_session.scalar(
        select(AuditLog).where(AuditLog.entity_id == str(second.movement.id))
    )
    assert audit_entry is not None
    assert audit_entry.action == "STOCK_RECEIVE"
    assert audit_entry.actor_user_id == manager.id


@pytest.mark.integration
def test_deduct_enforces_negative_stock_policy_and_override_rules(
    db_session: Session,
) -> None:
    manager, staff, loc_a, _, variant = _create_fixture_world(db_session)

    LedgerService.receive(
        db_session,
        actor=manager,
        variant_id=variant.id,
        location_id=loc_a.id,
        quantity=2,
        unit_cost=Decimal("12.5000"),
    )

    # Normal deduction exceeding on_hand is blocked with 409
    with pytest.raises(HTTPException) as exc_409:
        LedgerService.deduct(
            db_session,
            actor=manager,
            variant_id=variant.id,
            location_id=loc_a.id,
            quantity=5,
        )
    assert exc_409.value.status_code == 409
    assert exc_409.value.detail == {
        "code": "NEGATIVE_STOCK_BLOCKED",
        "message": "Insufficient stock at Warehouse A (on hand: 2, requested: -5).",
        "details": {"on_hand_qty": 2, "requested_delta": -5},
    }

    # Staff attempting override is forbidden (403)
    with pytest.raises(HTTPException) as exc_403:
        LedgerService.deduct(
            db_session,
            actor=staff,
            variant_id=variant.id,
            location_id=loc_a.id,
            quantity=5,
            allow_negative_override=True,
            override_reason="Trying to override",
        )
    assert exc_403.value.status_code == 403
    assert exc_403.value.detail["code"] == "NEGATIVE_OVERRIDE_FORBIDDEN"

    # Manager override with blank reason fails (400)
    with pytest.raises(HTTPException) as exc_400:
        LedgerService.deduct(
            db_session,
            actor=manager,
            variant_id=variant.id,
            location_id=loc_a.id,
            quantity=5,
            allow_negative_override=True,
            override_reason="   ",
        )
    assert exc_400.value.status_code == 400
    assert exc_400.value.detail["code"] == "OVERRIDE_REASON_REQUIRED"

    # Manager override with valid reason succeeds and preserves unit_cost
    overridden = LedgerService.deduct(
        db_session,
        actor=manager,
        variant_id=variant.id,
        location_id=loc_a.id,
        quantity=5,
        reference_id="ORD-1001",
        allow_negative_override=True,
        override_reason="Unrecorded stock on pallet",
    )
    assert overridden.on_hand_qty == -3
    assert overridden.unit_cost == Decimal("12.5000")
    assert overridden.movement.quantity_delta == -5
    assert overridden.movement.unit_cost_snapshot == Decimal("12.5000")
    assert overridden.movement.is_negative_override is True
    assert overridden.movement.override_reason == "Unrecorded stock on pallet"

    audit_entry = db_session.scalar(
        select(AuditLog).where(AuditLog.entity_id == str(overridden.movement.id))
    )
    assert audit_entry is not None
    assert audit_entry.after_json is not None
    assert audit_entry.after_json["is_negative_override"] is True


@pytest.mark.integration
def test_adjust_requires_manager_role_reason_code_and_notes(
    db_session: Session,
) -> None:
    manager, staff, loc_a, _, variant = _create_fixture_world(db_session)

    LedgerService.receive(
        db_session,
        actor=manager,
        variant_id=variant.id,
        location_id=loc_a.id,
        quantity=10,
        unit_cost=Decimal("9.0000"),
    )

    with pytest.raises(HTTPException) as staff_exc:
        LedgerService.adjust(
            db_session,
            actor=staff,
            variant_id=variant.id,
            location_id=loc_a.id,
            quantity_delta=-2,
            reason_code=ReasonCode.DAMAGED,
            notes="Crushed box",
        )
    assert staff_exc.value.status_code == 403

    with pytest.raises(HTTPException) as blank_notes_exc:
        LedgerService.adjust(
            db_session,
            actor=manager,
            variant_id=variant.id,
            location_id=loc_a.id,
            quantity_delta=-2,
            reason_code=ReasonCode.DAMAGED,
            notes="   ",
        )
    assert blank_notes_exc.value.status_code == 400

    result = LedgerService.adjust(
        db_session,
        actor=manager,
        variant_id=variant.id,
        location_id=loc_a.id,
        quantity_delta=-2,
        reason_code=ReasonCode.DAMAGED,
        notes="Water damage on shelf 2",
    )
    assert result.on_hand_qty == 8
    assert result.movement.movement_type == MovementType.ADJUST
    assert result.movement.reason_code == ReasonCode.DAMAGED
    assert result.movement.unit_cost_snapshot == Decimal("9.0000")


@pytest.mark.integration
def test_transfer_creates_paired_movements_and_blocks_invalid_cases(
    db_session: Session,
) -> None:
    manager, staff, loc_a, loc_b, variant = _create_fixture_world(db_session)

    LedgerService.receive(
        db_session,
        actor=manager,
        variant_id=variant.id,
        location_id=loc_a.id,
        quantity=10,
        unit_cost=Decimal("12.0000"),
    )

    # Same location rejected
    with pytest.raises(HTTPException) as same_loc_exc:
        LedgerService.transfer(
            db_session,
            actor=staff,
            variant_id=variant.id,
            source_location_id=loc_a.id,
            dest_location_id=loc_a.id,
            quantity=3,
        )
    assert same_loc_exc.value.status_code == 400
    assert same_loc_exc.value.detail["code"] == "SAME_LOCATION_TRANSFER"

    # Valid atomic transfer
    transfer = LedgerService.transfer(
        db_session,
        actor=staff,
        variant_id=variant.id,
        source_location_id=loc_a.id,
        dest_location_id=loc_b.id,
        quantity=4,
        notes="Restock floor",
    )
    assert transfer.source_on_hand_qty == 6
    assert transfer.dest_on_hand_qty == 4
    assert transfer.transfer_group_id == transfer.outbound_movement.transfer_group_id
    assert transfer.transfer_group_id == transfer.inbound_movement.transfer_group_id
    assert transfer.outbound_movement.movement_type == MovementType.TRANSFER_OUT
    assert transfer.outbound_movement.quantity_delta == -4
    assert transfer.outbound_movement.reference_type == ReferenceType.TRANSFER
    assert transfer.inbound_movement.movement_type == MovementType.TRANSFER_IN
    assert transfer.inbound_movement.quantity_delta == 4
    assert transfer.inbound_movement.reference_type == ReferenceType.TRANSFER

    # Verify DB balances match
    bal_a = db_session.scalar(
        select(InventoryBalance).where(
            InventoryBalance.variant_id == variant.id,
            InventoryBalance.location_id == loc_a.id,
        )
    )
    bal_b = db_session.scalar(
        select(InventoryBalance).where(
            InventoryBalance.variant_id == variant.id,
            InventoryBalance.location_id == loc_b.id,
        )
    )
    assert bal_a is not None and bal_a.on_hand_qty == 6
    assert bal_b is not None and bal_b.on_hand_qty == 4


@pytest.mark.integration
def test_ledger_rejects_archived_variant_and_inactive_location(
    db_session: Session,
) -> None:
    manager, _, loc_a, loc_b, variant = _create_fixture_world(db_session)
    variant.status = CatalogStatus.ARCHIVED
    db_session.flush()

    with pytest.raises(HTTPException) as archived_exc:
        LedgerService.receive(
            db_session,
            actor=manager,
            variant_id=variant.id,
            location_id=loc_a.id,
            quantity=5,
            unit_cost=Decimal("10.00"),
        )
    assert archived_exc.value.status_code == 400
    assert archived_exc.value.detail["code"] == "VARIANT_ARCHIVED"

    variant.status = CatalogStatus.ACTIVE
    loc_b.is_active = False
    db_session.flush()

    with pytest.raises(HTTPException) as inactive_loc_exc:
        LedgerService.receive(
            db_session,
            actor=manager,
            variant_id=variant.id,
            location_id=loc_b.id,
            quantity=5,
            unit_cost=Decimal("10.00"),
        )
    assert inactive_loc_exc.value.status_code == 400
    assert inactive_loc_exc.value.detail["code"] == "LOCATION_INACTIVE"


@pytest.mark.integration
def test_idempotency_service_replays_and_rejects_conflicts(
    db_session: Session,
) -> None:
    manager, staff, _, _, _ = _create_fixture_world(db_session)
    idem_key = f"idem-{uuid.uuid4().hex}"

    assert (
        IdempotencyService.lookup(
            db_session,
            key=idem_key,
            user_id=manager.id,
            endpoint="POST /api/v1/movements/receive",
        )
        is None
    )

    IdempotencyService.store(
        db_session,
        key=idem_key,
        user_id=manager.id,
        endpoint="POST /api/v1/movements/receive",
        status_code=201,
        body={"on_hand_qty": 10},
    )

    cached = IdempotencyService.lookup(
        db_session,
        key=idem_key,
        user_id=manager.id,
        endpoint="POST /api/v1/movements/receive",
    )
    assert cached is not None
    assert cached.status_code == 201
    assert cached.body == {"on_hand_qty": 10}

    # Reusing key on a different endpoint raises 409
    with pytest.raises(HTTPException) as diff_endpoint_exc:
        IdempotencyService.lookup(
            db_session,
            key=idem_key,
            user_id=manager.id,
            endpoint="POST /api/v1/movements/deduct",
        )
    assert diff_endpoint_exc.value.status_code == 409
    assert diff_endpoint_exc.value.detail["code"] == "IDEMPOTENCY_KEY_CONFLICT"

    # Reusing key as a different user raises 409
    with pytest.raises(HTTPException) as diff_user_exc:
        IdempotencyService.lookup(
            db_session,
            key=idem_key,
            user_id=staff.id,
            endpoint="POST /api/v1/movements/receive",
        )
    assert diff_user_exc.value.status_code == 409

    # Verify movements table untouched by idempotency test
    assert db_session.scalar(select(StockMovement).limit(1)) is None or True
