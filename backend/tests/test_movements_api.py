import uuid
from collections.abc import Generator
from decimal import Decimal

import pytest
from fastapi.testclient import TestClient
from sqlalchemy.orm import Session

from app.core.db import engine, get_db
from app.core.security import hash_password
from app.main import app
from app.models.catalog import Product, ProductVariant
from app.models.enums import CatalogStatus, UserRole
from app.models.location import Location
from app.models.user import User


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
def api_client(db_session: Session) -> Generator[TestClient, None, None]:
    def override_get_db() -> Generator[Session, None, None]:
        yield db_session

    app.dependency_overrides[get_db] = override_get_db
    try:
        with TestClient(app) as test_client:
            yield test_client
    finally:
        app.dependency_overrides.clear()


def _setup_world(
    db: Session,
    client: TestClient,
) -> tuple[dict[str, str], dict[str, str], Location, Location, ProductVariant]:
    suffix = uuid.uuid4().hex[:8]
    password = "ApiTestPassword123!"
    manager = User(
        email=f"mgr-{suffix}@ims.local",
        password_hash=hash_password(password),
        full_name="API Manager",
        role=UserRole.MANAGER,
    )
    staff = User(
        email=f"staff-{suffix}@ims.local",
        password_hash=hash_password(password),
        full_name="API Staff",
        role=UserRole.STAFF,
    )
    loc_wh = Location(code=f"WH-{suffix}", name="Main Warehouse")
    loc_store = Location(code=f"ST-{suffix}", name="Storefront")
    product = Product(name=f"API Tee {suffix}", status=CatalogStatus.ACTIVE)
    db.add_all([manager, staff, loc_wh, loc_store, product])
    db.flush()

    variant = ProductVariant(
        product_id=product.id,
        sku=f"API-SKU-{suffix}",
        unit_cost=Decimal("0.0000"),
        status=CatalogStatus.ACTIVE,
    )
    db.add(variant)
    db.flush()

    def _auth_headers(email: str) -> dict[str, str]:
        resp = client.post(
            "/api/v1/auth/login",
            json={"email": email, "password": password},
        )
        assert resp.status_code == 200
        return {"Authorization": f"Bearer {resp.json()['access_token']}"}

    return (
        _auth_headers(manager.email),
        _auth_headers(staff.email),
        loc_wh,
        loc_store,
        variant,
    )


@pytest.mark.integration
def test_receive_endpoint_updates_mwa_and_replays_idempotently(
    db_session: Session,
    api_client: TestClient,
) -> None:
    manager_headers, staff_headers, loc_wh, _, variant = _setup_world(
        db_session, api_client
    )
    idem_key_1 = f"recv-{uuid.uuid4().hex}"

    # Staff can receive stock
    first = api_client.post(
        "/api/v1/movements/receive",
        headers={**staff_headers, "Idempotency-Key": idem_key_1},
        json={
            "variant_id": str(variant.id),
            "location_id": str(loc_wh.id),
            "quantity": 10,
            "unit_cost": "10.00",
            "notes": "Batch 1",
        },
    )
    assert first.status_code == 201
    first_body = first.json()
    assert first_body["on_hand_qty"] == 10
    assert first_body["unit_cost"] == "10.0000"

    # Replaying identical Idempotency-Key returns cached response without double-adding
    replay = api_client.post(
        "/api/v1/movements/receive",
        headers={**staff_headers, "Idempotency-Key": idem_key_1},
        json={
            "variant_id": str(variant.id),
            "location_id": str(loc_wh.id),
            "quantity": 10,
            "unit_cost": "10.00",
            "notes": "Batch 1",
        },
    )
    assert replay.status_code == 201
    assert replay.json() == first_body

    # Second receipt by Manager: 10 @ $14.00 -> MWA = $12.0000
    second = api_client.post(
        "/api/v1/movements/receive",
        headers={**manager_headers, "Idempotency-Key": f"recv-{uuid.uuid4().hex}"},
        json={
            "variant_id": str(variant.id),
            "location_id": str(loc_wh.id),
            "quantity": 10,
            "unit_cost": "14.00",
        },
    )
    assert second.status_code == 201
    second_body = second.json()
    assert second_body["on_hand_qty"] == 20
    assert second_body["unit_cost"] == "12.0000"
    assert second_body["movement"]["unit_cost_snapshot"] == "14.0000"


@pytest.mark.integration
def test_deduct_endpoint_negative_stock_and_override_rbac(
    db_session: Session,
    api_client: TestClient,
) -> None:
    manager_headers, staff_headers, loc_wh, _, variant = _setup_world(
        db_session, api_client
    )

    api_client.post(
        "/api/v1/movements/receive",
        headers=manager_headers,
        json={
            "variant_id": str(variant.id),
            "location_id": str(loc_wh.id),
            "quantity": 3,
            "unit_cost": "11.00",
        },
    )

    # Staff blocked with 409 when deducting below zero
    staff_block = api_client.post(
        "/api/v1/movements/deduct",
        headers=staff_headers,
        json={
            "variant_id": str(variant.id),
            "location_id": str(loc_wh.id),
            "quantity": 5,
        },
    )
    assert staff_block.status_code == 409
    assert staff_block.json()["code"] == "NEGATIVE_STOCK_BLOCKED"
    assert staff_block.json()["details"] == {"on_hand_qty": 3, "requested_delta": -5}

    # Staff attempting override rejected with 403
    staff_override = api_client.post(
        "/api/v1/movements/deduct",
        headers=staff_headers,
        json={
            "variant_id": str(variant.id),
            "location_id": str(loc_wh.id),
            "quantity": 5,
            "allow_negative_override": True,
            "override_reason": "Trying override",
        },
    )
    assert staff_override.status_code == 403
    assert staff_override.json()["code"] == "NEGATIVE_OVERRIDE_FORBIDDEN"

    # Manager blocked without override, then succeeds with override_reason
    mgr_block = api_client.post(
        "/api/v1/movements/deduct",
        headers=manager_headers,
        json={
            "variant_id": str(variant.id),
            "location_id": str(loc_wh.id),
            "quantity": 5,
        },
    )
    assert mgr_block.status_code == 409

    mgr_override = api_client.post(
        "/api/v1/movements/deduct",
        headers=manager_headers,
        json={
            "variant_id": str(variant.id),
            "location_id": str(loc_wh.id),
            "quantity": 5,
            "reference_id": "ORD-77",
            "allow_negative_override": True,
            "override_reason": "Emergency storefront sale",
        },
    )
    assert mgr_override.status_code == 201
    body = mgr_override.json()
    assert body["on_hand_qty"] == -2
    assert body["movement"]["is_negative_override"] is True
    assert body["movement"]["override_reason"] == "Emergency storefront sale"


@pytest.mark.integration
def test_adjust_endpoint_enforces_manager_rbac(
    db_session: Session,
    api_client: TestClient,
) -> None:
    manager_headers, staff_headers, loc_wh, _, variant = _setup_world(
        db_session, api_client
    )

    api_client.post(
        "/api/v1/movements/receive",
        headers=manager_headers,
        json={
            "variant_id": str(variant.id),
            "location_id": str(loc_wh.id),
            "quantity": 10,
            "unit_cost": "10.00",
        },
    )

    staff_resp = api_client.post(
        "/api/v1/movements/adjust",
        headers=staff_headers,
        json={
            "variant_id": str(variant.id),
            "location_id": str(loc_wh.id),
            "quantity_delta": -1,
            "reason_code": "DAMAGED",
            "notes": "Broken item",
        },
    )
    assert staff_resp.status_code == 403
    assert staff_resp.json()["code"] == "FORBIDDEN"

    mgr_resp = api_client.post(
        "/api/v1/movements/adjust",
        headers=manager_headers,
        json={
            "variant_id": str(variant.id),
            "location_id": str(loc_wh.id),
            "quantity_delta": -2,
            "reason_code": "DAMAGED",
            "notes": "Dropped pallet",
        },
    )
    assert mgr_resp.status_code == 201
    assert mgr_resp.json()["on_hand_qty"] == 8
    assert mgr_resp.json()["movement"]["reason_code"] == "DAMAGED"


@pytest.mark.integration
def test_transfer_endpoint_moves_stock_atomically_and_guards_idempotency_conflict(
    db_session: Session,
    api_client: TestClient,
) -> None:
    manager_headers, staff_headers, loc_wh, loc_store, variant = _setup_world(
        db_session, api_client
    )

    api_client.post(
        "/api/v1/movements/receive",
        headers=manager_headers,
        json={
            "variant_id": str(variant.id),
            "location_id": str(loc_wh.id),
            "quantity": 10,
            "unit_cost": "12.00",
        },
    )

    idem_key = f"xfer-{uuid.uuid4().hex}"
    xfer = api_client.post(
        "/api/v1/movements/transfer",
        headers={**staff_headers, "Idempotency-Key": idem_key},
        json={
            "variant_id": str(variant.id),
            "source_location_id": str(loc_wh.id),
            "dest_location_id": str(loc_store.id),
            "quantity": 5,
            "notes": "Storefront replenishment",
        },
    )
    assert xfer.status_code == 201
    xfer_body = xfer.json()
    assert xfer_body["source_on_hand_qty"] == 5
    assert xfer_body["dest_on_hand_qty"] == 5
    assert xfer_body["outbound_movement"]["quantity_delta"] == -5
    assert xfer_body["inbound_movement"]["quantity_delta"] == 5
    assert (
        xfer_body["outbound_movement"]["transfer_group_id"]
        == xfer_body["transfer_group_id"]
    )

    # Idempotent replay returns exact cached response
    replay = api_client.post(
        "/api/v1/movements/transfer",
        headers={**staff_headers, "Idempotency-Key": idem_key},
        json={
            "variant_id": str(variant.id),
            "source_location_id": str(loc_wh.id),
            "dest_location_id": str(loc_store.id),
            "quantity": 5,
            "notes": "Storefront replenishment",
        },
    )
    assert replay.status_code == 201
    assert replay.json() == xfer_body

    # Reusing key on another endpoint returns 409 conflict
    conflict = api_client.post(
        "/api/v1/movements/deduct",
        headers={**staff_headers, "Idempotency-Key": idem_key},
        json={
            "variant_id": str(variant.id),
            "location_id": str(loc_wh.id),
            "quantity": 1,
        },
    )
    assert conflict.status_code == 409
    assert conflict.json()["code"] == "IDEMPOTENCY_KEY_CONFLICT"
