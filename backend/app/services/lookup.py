import uuid
from collections import defaultdict

from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.models.catalog import Product, ProductVariant
from app.models.enums import CatalogStatus
from app.models.inventory import InventoryBalance, StockMovement
from app.models.location import Location
from app.models.user import User
from app.schemas.lookup import (
    LocationsListResponse,
    LocationSummary,
    MovementReadItem,
    PaginatedMovementsResponse,
    ProductsListResponse,
    ProductVariantOption,
    ProductWithVariantsResponse,
    VariantBalanceSummary,
)


class LookupService:
    @staticmethod
    def list_locations(
        db: Session,
        *,
        include_inactive: bool = False,
    ) -> LocationsListResponse:
        stmt = select(Location).order_by(Location.code.asc(), Location.id.asc())
        if not include_inactive:
            stmt = stmt.where(Location.is_active.is_(True))
        rows = db.scalars(stmt).all()
        items = [LocationSummary.model_validate(loc) for loc in rows]
        return LocationsListResponse(items=items, total=len(items))

    @staticmethod
    def list_products(
        db: Session,
        *,
        page: int = 1,
        page_size: int = 50,
    ) -> ProductsListResponse:
        total = int(
            db.scalar(
                select(func.count(Product.id)).where(
                    Product.status == CatalogStatus.ACTIVE
                )
            )
            or 0
        )

        offset = (page - 1) * page_size
        products = db.scalars(
            select(Product)
            .where(Product.status == CatalogStatus.ACTIVE)
            .order_by(Product.name.asc(), Product.id.asc())
            .offset(offset)
            .limit(page_size)
        ).all()

        if not products:
            return ProductsListResponse(
                items=[],
                total=total,
                page=page,
                page_size=page_size,
            )

        active_locations = db.scalars(
            select(Location)
            .where(Location.is_active.is_(True))
            .order_by(Location.code.asc(), Location.id.asc())
        ).all()

        product_ids = [product.id for product in products]
        variants = db.scalars(
            select(ProductVariant)
            .where(
                ProductVariant.product_id.in_(product_ids),
                ProductVariant.status == CatalogStatus.ACTIVE,
            )
            .order_by(ProductVariant.sku.asc(), ProductVariant.id.asc())
        ).all()

        variant_ids = [variant.id for variant in variants]
        balances_by_key: dict[tuple[uuid.UUID, uuid.UUID], InventoryBalance] = {}
        if variant_ids and active_locations:
            active_loc_ids = [loc.id for loc in active_locations]
            balances = db.scalars(
                select(InventoryBalance).where(
                    InventoryBalance.variant_id.in_(variant_ids),
                    InventoryBalance.location_id.in_(active_loc_ids),
                )
            ).all()
            balances_by_key = {
                (bal.variant_id, bal.location_id): bal for bal in balances
            }

        variants_by_product: dict[uuid.UUID, list[ProductVariantOption]] = defaultdict(list)
        for variant in variants:
            balance_summaries: list[VariantBalanceSummary] = []
            total_on_hand = 0
            for loc in active_locations:
                bal = balances_by_key.get((variant.id, loc.id))
                on_hand = bal.on_hand_qty if bal is not None else 0
                total_on_hand += on_hand
                balance_summaries.append(
                    VariantBalanceSummary(
                        location_id=loc.id,
                        location_code=loc.code,
                        location_name=loc.name,
                        on_hand_qty=on_hand,
                        reorder_point=bal.reorder_point if bal is not None else 0,
                        target_stock_level=(
                            bal.target_stock_level if bal is not None else None
                        ),
                    )
                )

            variants_by_product[variant.product_id].append(
                ProductVariantOption(
                    id=variant.id,
                    product_id=variant.product_id,
                    sku=variant.sku,
                    barcode=variant.barcode,
                    attributes_json=dict(variant.attributes_json),
                    is_default=variant.is_default,
                    unit_cost=variant.unit_cost,
                    status=variant.status,
                    total_on_hand_qty=total_on_hand,
                    balances=balance_summaries,
                )
            )

        items = [
            ProductWithVariantsResponse(
                id=product.id,
                name=product.name,
                description=product.description,
                category=product.category,
                brand=product.brand,
                status=product.status,
                variants=variants_by_product[product.id],
            )
            for product in products
        ]
        return ProductsListResponse(
            items=items,
            total=total,
            page=page,
            page_size=page_size,
        )

    @staticmethod
    def list_movements(
        db: Session,
        *,
        page: int = 1,
        page_size: int = 50,
        variant_id: uuid.UUID | None = None,
        location_id: uuid.UUID | None = None,
    ) -> PaginatedMovementsResponse:
        count_stmt = select(func.count(StockMovement.id))
        query_stmt = (
            select(
                StockMovement,
                ProductVariant.sku,
                Product.name,
                Location.code,
                Location.name,
                User.full_name,
            )
            .join(ProductVariant, ProductVariant.id == StockMovement.variant_id)
            .join(Product, Product.id == ProductVariant.product_id)
            .join(Location, Location.id == StockMovement.location_id)
            .join(User, User.id == StockMovement.created_by)
        )

        if variant_id is not None:
            count_stmt = count_stmt.where(StockMovement.variant_id == variant_id)
            query_stmt = query_stmt.where(StockMovement.variant_id == variant_id)
        if location_id is not None:
            count_stmt = count_stmt.where(StockMovement.location_id == location_id)
            query_stmt = query_stmt.where(StockMovement.location_id == location_id)

        total = int(db.scalar(count_stmt) or 0)
        offset = (page - 1) * page_size
        rows = db.execute(
            query_stmt.order_by(
                StockMovement.created_at.desc(),
                StockMovement.id.desc(),
            )
            .offset(offset)
            .limit(page_size)
        ).all()

        items = [
            MovementReadItem(
                id=movement.id,
                variant_id=movement.variant_id,
                sku=sku,
                product_name=product_name,
                location_id=movement.location_id,
                location_code=location_code,
                location_name=location_name,
                movement_type=movement.movement_type,
                quantity_delta=movement.quantity_delta,
                balance_after=movement.balance_after,
                unit_cost_snapshot=movement.unit_cost_snapshot,
                reason_code=movement.reason_code,
                notes=movement.notes,
                reference_type=movement.reference_type,
                reference_id=movement.reference_id,
                transfer_group_id=movement.transfer_group_id,
                is_negative_override=movement.is_negative_override,
                override_reason=movement.override_reason,
                created_by=movement.created_by,
                created_by_name=actor_name,
                created_at=movement.created_at,
            )
            for (
                movement,
                sku,
                product_name,
                location_code,
                location_name,
                actor_name,
            ) in rows
        ]
        return PaginatedMovementsResponse(
            items=items,
            total=total,
            page=page,
            page_size=page_size,
        )
