import threading
import uuid
from collections.abc import Generator
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass
from decimal import Decimal

import pytest
from fastapi import HTTPException
from sqlalchemy import create_engine, func, select
from sqlalchemy.orm import Session, sessionmaker

from app.core.config import settings
from app.models.catalog import Product, ProductVariant
from app.models.enums import CatalogStatus, UserRole
from app.models.inventory import InventoryBalance, StockMovement
from app.models.location import Location
from app.models.user import User
from app.services.ledger import LedgerService

WORKER_COUNT = 20


@dataclass(frozen=True)
class ConcurrencyWorld:
    session_factory: sessionmaker[Session]
    user_id: uuid.UUID
    loc_a_id: uuid.UUID
    loc_b_id: uuid.UUID
    product_id: uuid.UUID
    variant_id: uuid.UUID


@pytest.fixture()
def concurrency_world() -> Generator[ConcurrencyWorld, None, None]:
    concurrent_engine = create_engine(
        settings.DATABASE_URL,
        pool_size=25,
        max_overflow=10,
        pool_pre_ping=True,
    )
    session_factory = sessionmaker(
        bind=concurrent_engine,
        autoflush=False,
        autocommit=False,
        expire_on_commit=False,
        class_=Session,
    )

    suffix = uuid.uuid4().hex[:10]
    with session_factory() as db:
        user = User(
            email=f"conc-{suffix}@ims.local",
            password_hash="argon2id$placeholder",
            full_name="Concurrency Worker",
            role=UserRole.MANAGER,
        )
        loc_a = Location(code=f"CA-{suffix}", name=f"Conc Warehouse A {suffix}")
        loc_b = Location(code=f"CB-{suffix}", name=f"Conc Storefront B {suffix}")
        product = Product(name=f"Conc Product {suffix}", status=CatalogStatus.ACTIVE)
        db.add_all([user, loc_a, loc_b, product])
        db.flush()

        variant = ProductVariant(
            product_id=product.id,
            sku=f"CONC-SKU-{suffix}",
            unit_cost=Decimal("0.0000"),
            status=CatalogStatus.ACTIVE,
        )
        db.add(variant)
        db.commit()

        world = ConcurrencyWorld(
            session_factory=session_factory,
            user_id=user.id,
            loc_a_id=loc_a.id,
            loc_b_id=loc_b.id,
            product_id=product.id,
            variant_id=variant.id,
        )

    try:
        yield world
    finally:
        # Archive/deactivate fixtures without violating append-only ledger triggers
        with session_factory() as cleanup_db:
            cleanup_variant = cleanup_db.get(ProductVariant, world.variant_id)
            if cleanup_variant is not None:
                cleanup_variant.status = CatalogStatus.ARCHIVED
            cleanup_product = cleanup_db.get(Product, world.product_id)
            if cleanup_product is not None:
                cleanup_product.status = CatalogStatus.ARCHIVED
            for loc_id in (world.loc_a_id, world.loc_b_id):
                cleanup_loc = cleanup_db.get(Location, loc_id)
                if cleanup_loc is not None:
                    cleanup_loc.is_active = False
            cleanup_user = cleanup_db.get(User, world.user_id)
            if cleanup_user is not None:
                cleanup_user.is_active = False
            cleanup_db.commit()
        concurrent_engine.dispose()


@pytest.mark.integration
@pytest.mark.concurrency
def test_20_concurrent_deductions_enforce_exact_balance_and_negative_stock_block(
    concurrency_world: ConcurrencyWorld,
) -> None:
    with concurrency_world.session_factory() as db:
        actor = db.get(User, concurrency_world.user_id)
        assert actor is not None
        LedgerService.receive(
            db,
            actor=actor,
            variant_id=concurrency_world.variant_id,
            location_id=concurrency_world.loc_a_id,
            quantity=10,
            unit_cost=Decimal("10.0000"),
        )
        db.commit()

    barrier = threading.Barrier(WORKER_COUNT)

    def _worker() -> tuple[str, str | None]:
        with concurrency_world.session_factory() as db:
            actor = db.get(User, concurrency_world.user_id)
            assert actor is not None
            barrier.wait()
            try:
                LedgerService.deduct(
                    db,
                    actor=actor,
                    variant_id=concurrency_world.variant_id,
                    location_id=concurrency_world.loc_a_id,
                    quantity=1,
                )
                db.commit()
                return ("ok", None)
            except HTTPException as exc:
                db.rollback()
                code = exc.detail["code"] if isinstance(exc.detail, dict) else None
                return (f"http_{exc.status_code}", code)
            except Exception as exc:  # pragma: no cover - unexpected failure diagnostic
                db.rollback()
                return ("error", f"{type(exc).__name__}: {exc}")

    with ThreadPoolExecutor(max_workers=WORKER_COUNT) as pool:
        futures = [pool.submit(_worker) for _ in range(WORKER_COUNT)]
        outcomes = [future.result() for future in futures]

    succeeded = [o for o in outcomes if o == ("ok", None)]
    blocked = [o for o in outcomes if o == ("http_409", "NEGATIVE_STOCK_BLOCKED")]
    unexpected = [o for o in outcomes if o not in (succeeded + blocked)]

    assert unexpected == []
    assert len(succeeded) == 10
    assert len(blocked) == 10

    with concurrency_world.session_factory() as db:
        balance = db.scalar(
            select(InventoryBalance).where(
                InventoryBalance.variant_id == concurrency_world.variant_id,
                InventoryBalance.location_id == concurrency_world.loc_a_id,
            )
        )
        assert balance is not None
        assert balance.on_hand_qty == 0

        ledger_sum = db.scalar(
            select(func.coalesce(func.sum(StockMovement.quantity_delta), 0)).where(
                StockMovement.variant_id == concurrency_world.variant_id,
                StockMovement.location_id == concurrency_world.loc_a_id,
            )
        )
        assert ledger_sum == 0


@pytest.mark.integration
@pytest.mark.concurrency
def test_20_concurrent_bidirectional_transfers_zero_deadlocks_and_conserve_stock(
    concurrency_world: ConcurrencyWorld,
) -> None:
    with concurrency_world.session_factory() as db:
        actor = db.get(User, concurrency_world.user_id)
        assert actor is not None
        LedgerService.receive(
            db,
            actor=actor,
            variant_id=concurrency_world.variant_id,
            location_id=concurrency_world.loc_a_id,
            quantity=50,
            unit_cost=Decimal("12.0000"),
        )
        LedgerService.receive(
            db,
            actor=actor,
            variant_id=concurrency_world.variant_id,
            location_id=concurrency_world.loc_b_id,
            quantity=50,
            unit_cost=Decimal("12.0000"),
        )
        db.commit()

    barrier = threading.Barrier(WORKER_COUNT)

    def _worker(index: int) -> tuple[str, str | None]:
        if index % 2 == 0:
            src_id, dst_id, qty = (
                concurrency_world.loc_a_id,
                concurrency_world.loc_b_id,
                2,
            )
        else:
            src_id, dst_id, qty = (
                concurrency_world.loc_b_id,
                concurrency_world.loc_a_id,
                1,
            )

        with concurrency_world.session_factory() as db:
            actor = db.get(User, concurrency_world.user_id)
            assert actor is not None
            barrier.wait()
            try:
                LedgerService.transfer(
                    db,
                    actor=actor,
                    variant_id=concurrency_world.variant_id,
                    source_location_id=src_id,
                    dest_location_id=dst_id,
                    quantity=qty,
                )
                db.commit()
                return ("ok", None)
            except Exception as exc:  # pragma: no cover - deadlock/failure diagnostic
                db.rollback()
                return ("error", f"{type(exc).__name__}: {exc}")

    with ThreadPoolExecutor(max_workers=WORKER_COUNT) as pool:
        futures = [pool.submit(_worker, i) for i in range(WORKER_COUNT)]
        outcomes = [future.result() for future in futures]

    failures = [o for o in outcomes if o != ("ok", None)]
    assert failures == []

    with concurrency_world.session_factory() as db:
        bal_a = db.scalar(
            select(InventoryBalance).where(
                InventoryBalance.variant_id == concurrency_world.variant_id,
                InventoryBalance.location_id == concurrency_world.loc_a_id,
            )
        )
        bal_b = db.scalar(
            select(InventoryBalance).where(
                InventoryBalance.variant_id == concurrency_world.variant_id,
                InventoryBalance.location_id == concurrency_world.loc_b_id,
            )
        )
        assert bal_a is not None and bal_b is not None
        # 50 - (10 * 2) + (10 * 1) = 40; 50 + (10 * 2) - (10 * 1) = 60
        assert bal_a.on_hand_qty == 40
        assert bal_b.on_hand_qty == 60
        assert bal_a.on_hand_qty + bal_b.on_hand_qty == 100

        for loc_id, expected_qty in (
            (concurrency_world.loc_a_id, 40),
            (concurrency_world.loc_b_id, 60),
        ):
            ledger_sum = db.scalar(
                select(func.coalesce(func.sum(StockMovement.quantity_delta), 0)).where(
                    StockMovement.variant_id == concurrency_world.variant_id,
                    StockMovement.location_id == loc_id,
                )
            )
            assert ledger_sum == expected_qty

        distinct_groups = db.scalar(
            select(func.count(func.distinct(StockMovement.transfer_group_id))).where(
                StockMovement.variant_id == concurrency_world.variant_id,
                StockMovement.transfer_group_id.is_not(None),
            )
        )
        assert distinct_groups == WORKER_COUNT


@pytest.mark.integration
@pytest.mark.concurrency
def test_20_concurrent_receipts_serialize_mwa_cost_and_exact_balance(
    concurrency_world: ConcurrencyWorld,
) -> None:
    barrier = threading.Barrier(WORKER_COUNT)

    def _worker(index: int) -> tuple[str, str | None]:
        loc_id = (
            concurrency_world.loc_a_id
            if index % 2 == 0
            else concurrency_world.loc_b_id
        )
        unit_cost = Decimal("10.0000") if index < 10 else Decimal("14.0000")

        with concurrency_world.session_factory() as db:
            actor = db.get(User, concurrency_world.user_id)
            assert actor is not None
            barrier.wait()
            try:
                LedgerService.receive(
                    db,
                    actor=actor,
                    variant_id=concurrency_world.variant_id,
                    location_id=loc_id,
                    quantity=1,
                    unit_cost=unit_cost,
                )
                db.commit()
                return ("ok", None)
            except Exception as exc:  # pragma: no cover - deadlock/failure diagnostic
                db.rollback()
                return ("error", f"{type(exc).__name__}: {exc}")

    with ThreadPoolExecutor(max_workers=WORKER_COUNT) as pool:
        futures = [pool.submit(_worker, i) for i in range(WORKER_COUNT)]
        outcomes = [future.result() for future in futures]

    failures = [o for o in outcomes if o != ("ok", None)]
    assert failures == []

    with concurrency_world.session_factory() as db:
        variant = db.get(ProductVariant, concurrency_world.variant_id)
        assert variant is not None

        balances = db.scalars(
            select(InventoryBalance).where(
                InventoryBalance.variant_id == concurrency_world.variant_id
            )
        ).all()
        total_on_hand = sum(b.on_hand_qty for b in balances)
        assert total_on_hand == WORKER_COUNT

        ledger_sum = db.scalar(
            select(func.coalesce(func.sum(StockMovement.quantity_delta), 0)).where(
                StockMovement.variant_id == concurrency_world.variant_id
            )
        )
        assert ledger_sum == WORKER_COUNT

        total_receipt_value = db.scalar(
            select(
                func.coalesce(
                    func.sum(StockMovement.quantity_delta * StockMovement.unit_cost_snapshot),
                    0,
                )
            ).where(StockMovement.variant_id == concurrency_world.variant_id)
        )
        assert total_receipt_value == Decimal("240.0000")

        # 10 @ $10.00 + 10 @ $14.00 -> exact mean $12.0000 (within 4-decimal step rounding bound)
        assert abs(variant.unit_cost - Decimal("12.0000")) <= Decimal("0.0010")
