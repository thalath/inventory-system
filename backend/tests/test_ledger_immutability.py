import uuid
from collections.abc import Generator
from decimal import Decimal

import pytest
from sqlalchemy import text
from sqlalchemy.exc import DBAPIError, IntegrityError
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


def _pg_sqlstate(exc: DBAPIError) -> str | None:
    return getattr(exc.orig, "sqlstate", None)


@pytest.fixture()
def db_session() -> Generator[Session, None, None]:
    connection = engine.connect()
    transaction = connection.begin()
    session = Session(bind=connection, expire_on_commit=False)
    try:
        yield session
    finally:
        session.close()
        transaction.rollback()
        connection.close()


def _create_base_entities(
    db: Session,
    suffix: str,
) -> tuple[User, Location, Product, ProductVariant]:
    user = User(
        email=f"user-{suffix}@ims.local",
        password_hash="argon2id$placeholder",
        full_name="Test User",
        role=UserRole.ADMIN,
    )
    location = Location(
        code=f"LOC-{suffix}",
        name=f"Location {suffix}",
    )
    product = Product(
        name=f"Product {suffix}",
        category="Apparel",
        status=CatalogStatus.ACTIVE,
    )
    db.add_all([user, location, product])
    db.flush()

    variant = ProductVariant(
        product_id=product.id,
        sku=f"SKU-{suffix}",
        barcode=f"BC-{suffix}",
        unit_cost=Decimal("10.0000"),
        status=CatalogStatus.ACTIVE,
    )
    db.add(variant)
    db.flush()
    return user, location, product, variant


@pytest.mark.integration
def test_stock_movements_rejects_update_with_42501(db_session: Session) -> None:
    user, location, _, variant = _create_base_entities(db_session, uuid.uuid4().hex[:8])
    movement = StockMovement(
        variant_id=variant.id,
        location_id=location.id,
        movement_type=MovementType.RECEIVE,
        quantity_delta=10,
        balance_after=10,
        unit_cost_snapshot=Decimal("10.0000"),
        reference_type=ReferenceType.MANUAL,
        created_by=user.id,
    )
    db_session.add(movement)
    db_session.flush()

    with pytest.raises(DBAPIError) as exc_info:
        with db_session.begin_nested():
            db_session.execute(
                text("UPDATE stock_movements SET quantity_delta = 99 WHERE id = :id"),
                {"id": movement.id},
            )

    assert _pg_sqlstate(exc_info.value) == "42501"


@pytest.mark.integration
def test_stock_movements_rejects_delete_with_42501(db_session: Session) -> None:
    user, location, _, variant = _create_base_entities(db_session, uuid.uuid4().hex[:8])
    movement = StockMovement(
        variant_id=variant.id,
        location_id=location.id,
        movement_type=MovementType.RECEIVE,
        quantity_delta=5,
        balance_after=5,
        unit_cost_snapshot=Decimal("10.0000"),
        reference_type=ReferenceType.MANUAL,
        created_by=user.id,
    )
    db_session.add(movement)
    db_session.flush()

    with pytest.raises(DBAPIError) as exc_info:
        with db_session.begin_nested():
            db_session.execute(
                text("DELETE FROM stock_movements WHERE id = :id"),
                {"id": movement.id},
            )

    assert _pg_sqlstate(exc_info.value) == "42501"


@pytest.mark.integration
def test_audit_logs_rejects_update_and_delete_with_42501(db_session: Session) -> None:
    user, _, _, _ = _create_base_entities(db_session, uuid.uuid4().hex[:8])
    audit_row = AuditLog(
        actor_user_id=user.id,
        action="STOCK_RECEIVE",
        entity_type="stock_movement",
        entity_id=str(uuid.uuid4()),
        after_json={"quantity_delta": 10},
    )
    db_session.add(audit_row)
    db_session.flush()

    with pytest.raises(DBAPIError) as update_exc:
        with db_session.begin_nested():
            db_session.execute(
                text("UPDATE audit_logs SET action = 'TAMPERED' WHERE id = :id"),
                {"id": audit_row.id},
            )
    assert _pg_sqlstate(update_exc.value) == "42501"

    with pytest.raises(DBAPIError) as delete_exc:
        with db_session.begin_nested():
            db_session.execute(
                text("DELETE FROM audit_logs WHERE id = :id"),
                {"id": audit_row.id},
            )
    assert _pg_sqlstate(delete_exc.value) == "42501"


@pytest.mark.integration
def test_check_constraints_enforce_ledger_and_catalog_invariants(
    db_session: Session,
) -> None:
    user, location, product, variant = _create_base_entities(
        db_session, uuid.uuid4().hex[:8]
    )

    # quantity_delta <> 0
    with pytest.raises(IntegrityError):
        with db_session.begin_nested():
            db_session.add(
                StockMovement(
                    variant_id=variant.id,
                    location_id=location.id,
                    movement_type=MovementType.RECEIVE,
                    quantity_delta=0,
                    balance_after=0,
                    unit_cost_snapshot=Decimal("10.0000"),
                    reference_type=ReferenceType.MANUAL,
                    created_by=user.id,
                )
            )
            db_session.flush()

    # product_variants.unit_cost >= 0
    with pytest.raises(IntegrityError):
        with db_session.begin_nested():
            db_session.add(
                ProductVariant(
                    product_id=product.id,
                    sku=f"NEG-{uuid.uuid4().hex[:6]}",
                    unit_cost=Decimal("-1.0000"),
                )
            )
            db_session.flush()

    # stock_movements.unit_cost_snapshot >= 0
    with pytest.raises(IntegrityError):
        with db_session.begin_nested():
            db_session.add(
                StockMovement(
                    variant_id=variant.id,
                    location_id=location.id,
                    movement_type=MovementType.RECEIVE,
                    quantity_delta=1,
                    balance_after=1,
                    unit_cost_snapshot=Decimal("-0.0001"),
                    reference_type=ReferenceType.MANUAL,
                    created_by=user.id,
                )
            )
            db_session.flush()

    # is_negative_override = true requires non-blank override_reason
    for bad_reason in (None, "   "):
        with pytest.raises(IntegrityError):
            with db_session.begin_nested():
                db_session.add(
                    StockMovement(
                        variant_id=variant.id,
                        location_id=location.id,
                        movement_type=MovementType.DEDUCT,
                        quantity_delta=-5,
                        balance_after=-5,
                        unit_cost_snapshot=Decimal("10.0000"),
                        reference_type=ReferenceType.MANUAL,
                        is_negative_override=True,
                        override_reason=bad_reason,
                        created_by=user.id,
                    )
                )
                db_session.flush()

    # movement_type = 'ADJUST' requires reason_code
    with pytest.raises(IntegrityError):
        with db_session.begin_nested():
            db_session.add(
                StockMovement(
                    variant_id=variant.id,
                    location_id=location.id,
                    movement_type=MovementType.ADJUST,
                    quantity_delta=-1,
                    balance_after=-1,
                    unit_cost_snapshot=Decimal("10.0000"),
                    reason_code=None,
                    reference_type=ReferenceType.MANUAL,
                    created_by=user.id,
                )
            )
            db_session.flush()

    # Valid ADJUST with reason_code succeeds
    valid_adjust = StockMovement(
        variant_id=variant.id,
        location_id=location.id,
        movement_type=MovementType.ADJUST,
        quantity_delta=2,
        balance_after=2,
        unit_cost_snapshot=Decimal("10.0000"),
        reason_code=ReasonCode.FOUND,
        notes="Found during shelf check",
        reference_type=ReferenceType.MANUAL,
        created_by=user.id,
    )
    db_session.add(valid_adjust)
    db_session.flush()

    # target_stock_level >= reorder_point
    with pytest.raises(IntegrityError):
        with db_session.begin_nested():
            db_session.add(
                InventoryBalance(
                    variant_id=variant.id,
                    location_id=location.id,
                    on_hand_qty=5,
                    reorder_point=10,
                    target_stock_level=5,
                )
            )
            db_session.flush()


@pytest.mark.integration
def test_case_insensitive_uniques_and_nullable_barcodes(db_session: Session) -> None:
    suffix = uuid.uuid4().hex[:8]
    user, location, product, variant = _create_base_entities(db_session, suffix)

    # Case-insensitive email uniqueness
    with pytest.raises(IntegrityError):
        with db_session.begin_nested():
            db_session.add(
                User(
                    email=user.email.upper(),
                    password_hash="argon2id$placeholder",
                    full_name="Duplicate Email",
                    role=UserRole.STAFF,
                )
            )
            db_session.flush()

    # Case-insensitive location code uniqueness
    with pytest.raises(IntegrityError):
        with db_session.begin_nested():
            db_session.add(
                Location(
                    code=location.code.lower(),
                    name="Duplicate Code",
                )
            )
            db_session.flush()

    # Case-insensitive SKU uniqueness
    with pytest.raises(IntegrityError):
        with db_session.begin_nested():
            db_session.add(
                ProductVariant(
                    product_id=product.id,
                    sku=variant.sku.lower(),
                    unit_cost=Decimal("5.0000"),
                )
            )
            db_session.flush()

    # Duplicate non-null barcode rejected
    with pytest.raises(IntegrityError):
        with db_session.begin_nested():
            db_session.add(
                ProductVariant(
                    product_id=product.id,
                    sku=f"SKU-OTHER-{suffix}",
                    barcode=variant.barcode,
                    unit_cost=Decimal("5.0000"),
                )
            )
            db_session.flush()

    # Multiple NULL barcodes allowed
    null_bc_1 = ProductVariant(
        product_id=product.id,
        sku=f"SKU-NULL1-{suffix}",
        barcode=None,
        unit_cost=Decimal("5.0000"),
    )
    null_bc_2 = ProductVariant(
        product_id=product.id,
        sku=f"SKU-NULL2-{suffix}",
        barcode=None,
        unit_cost=Decimal("5.0000"),
    )
    db_session.add_all([null_bc_1, null_bc_2])
    db_session.flush()
