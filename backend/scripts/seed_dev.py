from __future__ import annotations

import os
import sys
from dataclasses import dataclass
from decimal import Decimal
from pathlib import Path

BACKEND_DIR = Path(__file__).resolve().parents[1]
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

from sqlalchemy import func, select  # noqa: E402
from sqlalchemy.orm import Session  # noqa: E402

from app.core.db import SessionLocal  # noqa: E402
from app.core.security import hash_password  # noqa: E402
from app.models.catalog import Product, ProductVariant  # noqa: E402
from app.models.enums import (  # noqa: E402
    CatalogStatus,
    MovementType,
    ReferenceType,
    UserRole,
)
from app.models.inventory import InventoryBalance, StockMovement  # noqa: E402
from app.models.location import Location  # noqa: E402
from app.models.user import User  # noqa: E402

DEFAULT_DEV_PASSWORD = os.environ.get("SEED_DEFAULT_PASSWORD", "ChangeMe123!")


@dataclass(frozen=True)
class SeedSummary:
    users_created: int
    locations_created: int
    products_created: int
    variants_created: int
    balances_created: int
    movements_created: int


@dataclass(frozen=True)
class _SeedUserSpec:
    email: str
    full_name: str
    role: UserRole


@dataclass(frozen=True)
class _SeedLocationSpec:
    code: str
    name: str
    address: str


@dataclass(frozen=True)
class _SeedVariantSpec:
    sku: str
    barcode: str | None
    attributes: dict[str, str]
    is_default: bool
    unit_cost: Decimal
    initial_stock: dict[str, int]


@dataclass(frozen=True)
class _SeedProductSpec:
    name: str
    description: str
    category: str
    brand: str
    option_dimensions: list[str]
    variants: tuple[_SeedVariantSpec, ...]


_SEED_USERS: tuple[_SeedUserSpec, ...] = (
    _SeedUserSpec(email="admin@ims.local", full_name="Admin User", role=UserRole.ADMIN),
    _SeedUserSpec(email="manager@ims.local", full_name="Manager User", role=UserRole.MANAGER),
    _SeedUserSpec(email="staff@ims.local", full_name="Staff User", role=UserRole.STAFF),
)

_SEED_LOCATIONS: tuple[_SeedLocationSpec, ...] = (
    _SeedLocationSpec(
        code="WH-MAIN",
        name="Main Warehouse",
        address="100 Industrial Way",
    ),
    _SeedLocationSpec(
        code="STORE-01",
        name="Storefront",
        address="250 Market Street",
    ),
)

_SEED_PRODUCTS: tuple[_SeedProductSpec, ...] = (
    _SeedProductSpec(
        name="Classic Cotton Tee",
        description="Everyday 100% combed cotton crew-neck t-shirt.",
        category="Apparel",
        brand="IMS Basics",
        option_dimensions=["Size", "Color"],
        variants=(
            _SeedVariantSpec(
                sku="TEE-BLK-M",
                barcode="8901000000012",
                attributes={"size": "M", "color": "Black"},
                is_default=False,
                unit_cost=Decimal("10.0000"),
                initial_stock={"WH-MAIN": 10, "STORE-01": 5},
            ),
            _SeedVariantSpec(
                sku="TEE-NVY-L",
                barcode="8901000000029",
                attributes={"size": "L", "color": "Navy"},
                is_default=False,
                unit_cost=Decimal("10.0000"),
                initial_stock={"WH-MAIN": 0, "STORE-01": 0},
            ),
        ),
    ),
    _SeedProductSpec(
        name="Canvas Tote Bag",
        description="Heavy-duty 12oz natural canvas carryall tote.",
        category="Accessories",
        brand="IMS Basics",
        option_dimensions=[],
        variants=(
            _SeedVariantSpec(
                sku="TOTE-NAT-01",
                barcode="8901000000036",
                attributes={},
                is_default=True,
                unit_cost=Decimal("8.5000"),
                initial_stock={"WH-MAIN": 20, "STORE-01": 4},
            ),
        ),
    ),
)


def seed_dev_data(db: Session, *, default_password: str | None = None) -> SeedSummary:
    password = default_password or DEFAULT_DEV_PASSWORD
    users_created = 0
    locations_created = 0
    products_created = 0
    variants_created = 0
    balances_created = 0
    movements_created = 0

    users_by_email: dict[str, User] = {}
    for user_spec in _SEED_USERS:
        existing_user = db.scalar(
            select(User).where(func.lower(User.email) == user_spec.email.lower())
        )
        if existing_user is None:
            existing_user = User(
                email=user_spec.email,
                password_hash=hash_password(password),
                full_name=user_spec.full_name,
                role=user_spec.role,
                is_active=True,
            )
            db.add(existing_user)
            db.flush()
            users_created += 1
        users_by_email[user_spec.email] = existing_user

    admin_user = users_by_email["admin@ims.local"]

    locations_by_code: dict[str, Location] = {}
    for loc_spec in _SEED_LOCATIONS:
        existing_loc = db.scalar(
            select(Location).where(func.lower(Location.code) == loc_spec.code.lower())
        )
        if existing_loc is None:
            existing_loc = Location(
                code=loc_spec.code,
                name=loc_spec.name,
                address=loc_spec.address,
                is_active=True,
            )
            db.add(existing_loc)
            db.flush()
            locations_created += 1
        locations_by_code[loc_spec.code] = existing_loc

    for prod_spec in _SEED_PRODUCTS:
        product = db.scalar(select(Product).where(Product.name == prod_spec.name))
        if product is None:
            product = Product(
                name=prod_spec.name,
                description=prod_spec.description,
                category=prod_spec.category,
                brand=prod_spec.brand,
                option_dimensions_json=list(prod_spec.option_dimensions),
                status=CatalogStatus.ACTIVE,
            )
            db.add(product)
            db.flush()
            products_created += 1

        for var_spec in prod_spec.variants:
            variant = db.scalar(
                select(ProductVariant).where(
                    func.lower(ProductVariant.sku) == var_spec.sku.lower()
                )
            )
            if variant is None:
                variant = ProductVariant(
                    product_id=product.id,
                    sku=var_spec.sku,
                    barcode=var_spec.barcode,
                    attributes_json=dict(var_spec.attributes),
                    is_default=var_spec.is_default,
                    unit_cost=var_spec.unit_cost,
                    status=CatalogStatus.ACTIVE,
                )
                db.add(variant)
                db.flush()
                variants_created += 1

            for loc_code, initial_qty in var_spec.initial_stock.items():
                location = locations_by_code[loc_code]
                balance = db.scalar(
                    select(InventoryBalance).where(
                        InventoryBalance.variant_id == variant.id,
                        InventoryBalance.location_id == location.id,
                    )
                )
                if balance is None:
                    balance = InventoryBalance(
                        variant_id=variant.id,
                        location_id=location.id,
                        on_hand_qty=initial_qty,
                        reorder_point=5,
                        target_stock_level=20,
                    )
                    db.add(balance)
                    db.flush()
                    balances_created += 1

                    if initial_qty > 0:
                        db.add(
                            StockMovement(
                                variant_id=variant.id,
                                location_id=location.id,
                                movement_type=MovementType.RECEIVE,
                                quantity_delta=initial_qty,
                                balance_after=initial_qty,
                                unit_cost_snapshot=variant.unit_cost,
                                notes="Initial dev seed stock",
                                reference_type=ReferenceType.MANUAL,
                                reference_id="SEED-INIT",
                                created_by=admin_user.id,
                            )
                        )
                        db.flush()
                        movements_created += 1

    return SeedSummary(
        users_created=users_created,
        locations_created=locations_created,
        products_created=products_created,
        variants_created=variants_created,
        balances_created=balances_created,
        movements_created=movements_created,
    )


def main() -> None:
    db = SessionLocal()
    try:
        summary = seed_dev_data(db)
        db.commit()
    except Exception:
        db.rollback()
        raise
    finally:
        db.close()

    print(
        "Dev seed complete: "
        f"users=+{summary.users_created}, "
        f"locations=+{summary.locations_created}, "
        f"products=+{summary.products_created}, "
        f"variants=+{summary.variants_created}, "
        f"balances=+{summary.balances_created}, "
        f"movements=+{summary.movements_created}"
    )


if __name__ == "__main__":
    main()
