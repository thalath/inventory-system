from collections.abc import Generator

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.core.db import engine, get_db
from app.main import app
from app.models.catalog import Product, ProductVariant
from app.models.inventory import InventoryBalance, StockMovement
from app.models.location import Location
from app.models.user import User
from scripts.seed_dev import DEFAULT_DEV_PASSWORD, seed_dev_data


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


@pytest.fixture()
def seeded_client(db_session: Session) -> Generator[TestClient, None, None]:
    seed_dev_data(db_session)
    db_session.flush()

    def override_get_db() -> Generator[Session, None, None]:
        yield db_session

    app.dependency_overrides[get_db] = override_get_db
    try:
        with TestClient(app) as test_client:
            yield test_client
    finally:
        app.dependency_overrides.clear()


@pytest.mark.integration
def test_seed_dev_data_is_idempotent(db_session: Session) -> None:
    seed_dev_data(db_session)
    db_session.flush()

    user_count_1 = db_session.scalar(select(func.count(User.id)))
    location_count_1 = db_session.scalar(select(func.count(Location.id)))
    product_count_1 = db_session.scalar(select(func.count(Product.id)))
    variant_count_1 = db_session.scalar(select(func.count(ProductVariant.id)))
    balance_count_1 = db_session.scalar(select(func.count(InventoryBalance.id)))
    movement_count_1 = db_session.scalar(select(func.count(StockMovement.id)))

    # Verify required seed entities exist
    seeded_emails = set(
        db_session.scalars(
            select(func.lower(User.email)).where(
                func.lower(User.email).in_(
                    ["admin@ims.local", "manager@ims.local", "staff@ims.local"]
                )
            )
        )
    )
    assert seeded_emails == {"admin@ims.local", "manager@ims.local", "staff@ims.local"}

    seeded_codes = set(
        db_session.scalars(
            select(Location.code).where(Location.code.in_(["WH-MAIN", "STORE-01"]))
        )
    )
    assert seeded_codes == {"WH-MAIN", "STORE-01"}

    seeded_skus = set(
        db_session.scalars(
            select(ProductVariant.sku).where(
                ProductVariant.sku.in_(["TEE-BLK-M", "TEE-NVY-L", "TOTE-NAT-01"])
            )
        )
    )
    assert seeded_skus == {"TEE-BLK-M", "TEE-NVY-L", "TOTE-NAT-01"}

    # Second run creates zero duplicates
    second = seed_dev_data(db_session)
    db_session.flush()

    assert second.users_created == 0
    assert second.locations_created == 0
    assert second.products_created == 0
    assert second.variants_created == 0
    assert second.balances_created == 0
    assert second.movements_created == 0

    assert db_session.scalar(select(func.count(User.id))) == user_count_1
    assert db_session.scalar(select(func.count(Location.id))) == location_count_1
    assert db_session.scalar(select(func.count(Product.id))) == product_count_1
    assert db_session.scalar(select(func.count(ProductVariant.id))) == variant_count_1
    assert db_session.scalar(select(func.count(InventoryBalance.id))) == balance_count_1
    assert db_session.scalar(select(func.count(StockMovement.id))) == movement_count_1

    # Verify ledger sums match seeded on_hand_qty for seeded SKUs
    balances = db_session.scalars(
        select(InventoryBalance)
        .join(ProductVariant, ProductVariant.id == InventoryBalance.variant_id)
        .where(ProductVariant.sku.in_(["TEE-BLK-M", "TEE-NVY-L", "TOTE-NAT-01"]))
    ).all()
    for balance in balances:
        ledger_sum = db_session.scalar(
            select(func.coalesce(func.sum(StockMovement.quantity_delta), 0)).where(
                StockMovement.variant_id == balance.variant_id,
                StockMovement.location_id == balance.location_id,
            )
        )
        assert ledger_sum == balance.on_hand_qty


@pytest.mark.integration
def test_lookup_endpoints_require_authentication(seeded_client: TestClient) -> None:
    assert seeded_client.get("/api/v1/locations").status_code == 401
    assert seeded_client.get("/api/v1/products").status_code == 401
    assert seeded_client.get("/api/v1/movements").status_code == 401


@pytest.mark.integration
def test_lookup_endpoints_return_seeded_data_and_filters(
    seeded_client: TestClient,
) -> None:
    login_resp = seeded_client.post(
        "/api/v1/auth/login",
        json={"email": "staff@ims.local", "password": DEFAULT_DEV_PASSWORD},
    )
    assert login_resp.status_code == 200
    headers = {"Authorization": f"Bearer {login_resp.json()['access_token']}"}

    loc_resp = seeded_client.get("/api/v1/locations", headers=headers)
    assert loc_resp.status_code == 200
    loc_body = loc_resp.json()
    loc_codes = {item["code"] for item in loc_body["items"]}
    assert {"WH-MAIN", "STORE-01"}.issubset(loc_codes)
    assert loc_body["total"] >= 2

    prod_resp = seeded_client.get("/api/v1/products?page=1&page_size=50", headers=headers)
    assert prod_resp.status_code == 200
    prod_body = prod_resp.json()
    assert prod_body["page"] == 1
    assert prod_body["page_size"] == 50
    assert prod_body["total"] >= 2

    variants_by_sku = {
        variant["sku"]: variant
        for product in prod_body["items"]
        for variant in product["variants"]
    }
    assert "TEE-BLK-M" in variants_by_sku
    assert "TEE-NVY-L" in variants_by_sku
    assert "TOTE-NAT-01" in variants_by_sku

    tee_blk = variants_by_sku["TEE-BLK-M"]
    assert tee_blk["total_on_hand_qty"] == 15
    assert tee_blk["unit_cost"] == "10.0000"
    wh_balance = next(b for b in tee_blk["balances"] if b["location_code"] == "WH-MAIN")
    assert wh_balance["on_hand_qty"] == 10

    mov_resp = seeded_client.get(
        f"/api/v1/movements?variant_id={tee_blk['id']}&location_id={wh_balance['location_id']}",
        headers=headers,
    )
    assert mov_resp.status_code == 200
    mov_body = mov_resp.json()
    assert mov_body["total"] >= 1
    assert mov_body["page"] == 1
    first_mov = mov_body["items"][0]
    assert first_mov["sku"] == "TEE-BLK-M"
    assert first_mov["location_code"] == "WH-MAIN"
    assert first_mov["movement_type"] == "RECEIVE"
    assert first_mov["quantity_delta"] == 10
    assert first_mov["balance_after"] == 10
