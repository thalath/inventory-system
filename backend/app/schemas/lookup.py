import uuid
from datetime import datetime
from decimal import Decimal
from typing import Any

from pydantic import BaseModel, ConfigDict

from app.models.enums import CatalogStatus, MovementType, ReasonCode, ReferenceType


class LocationSummary(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    code: str
    name: str
    address: str | None
    is_active: bool


class LocationsListResponse(BaseModel):
    items: list[LocationSummary]
    total: int


class VariantBalanceSummary(BaseModel):
    location_id: uuid.UUID
    location_code: str
    location_name: str
    on_hand_qty: int
    reorder_point: int
    target_stock_level: int | None


class ProductVariantOption(BaseModel):
    id: uuid.UUID
    product_id: uuid.UUID
    sku: str
    barcode: str | None
    attributes_json: dict[str, Any]
    is_default: bool
    unit_cost: Decimal
    status: CatalogStatus
    total_on_hand_qty: int
    balances: list[VariantBalanceSummary]


class ProductWithVariantsResponse(BaseModel):
    id: uuid.UUID
    name: str
    description: str | None
    category: str | None
    brand: str | None
    status: CatalogStatus
    variants: list[ProductVariantOption]


class ProductsListResponse(BaseModel):
    items: list[ProductWithVariantsResponse]
    total: int
    page: int
    page_size: int


class MovementReadItem(BaseModel):
    id: uuid.UUID
    variant_id: uuid.UUID
    sku: str
    product_name: str
    location_id: uuid.UUID
    location_code: str
    location_name: str
    movement_type: MovementType
    quantity_delta: int
    balance_after: int
    unit_cost_snapshot: Decimal
    reason_code: ReasonCode | None
    notes: str | None
    reference_type: ReferenceType
    reference_id: str | None
    transfer_group_id: uuid.UUID | None
    is_negative_override: bool
    override_reason: str | None
    created_by: uuid.UUID
    created_by_name: str
    created_at: datetime


class PaginatedMovementsResponse(BaseModel):
    items: list[MovementReadItem]
    total: int
    page: int
    page_size: int
