import uuid
from datetime import datetime
from decimal import Decimal

from sqlalchemy import (
    Boolean,
    CheckConstraint,
    DateTime,
    ForeignKey,
    Index,
    Integer,
    Numeric,
    Text,
    UniqueConstraint,
    func,
    text,
)
from sqlalchemy import (
    Enum as SAEnum,
)
from sqlalchemy.dialects.postgresql import UUID
from sqlalchemy.orm import Mapped, mapped_column

from app.core.db import Base
from app.models.enums import MovementType, ReasonCode, ReferenceType


class InventoryBalance(Base):
    __tablename__ = "inventory_balances"
    __table_args__ = (
        UniqueConstraint(
            "variant_id",
            "location_id",
            name="uq_inventory_balances_variant_location",
        ),
        CheckConstraint("reorder_point >= 0", name="ck_inventory_balances_reorder_non_negative"),
        CheckConstraint(
            "target_stock_level IS NULL OR target_stock_level >= reorder_point",
            name="ck_inventory_balances_target_gte_reorder",
        ),
    )

    id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True),
        primary_key=True,
        default=uuid.uuid4,
    )
    variant_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey("product_variants.id"),
        nullable=False,
    )
    location_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey("locations.id"),
        nullable=False,
    )
    on_hand_qty: Mapped[int] = mapped_column(
        Integer,
        nullable=False,
        default=0,
        server_default=text("0"),
    )
    reorder_point: Mapped[int] = mapped_column(
        Integer,
        nullable=False,
        default=0,
        server_default=text("0"),
    )
    target_stock_level: Mapped[int | None] = mapped_column(Integer, nullable=True)
    low_stock_alerted_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True),
        nullable=True,
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        nullable=False,
        server_default=func.now(),
        onupdate=func.now(),
    )


class StockMovement(Base):
    __tablename__ = "stock_movements"
    __table_args__ = (
        CheckConstraint("quantity_delta <> 0", name="ck_stock_movements_quantity_delta_nonzero"),
        CheckConstraint(
            "unit_cost_snapshot >= 0",
            name="ck_stock_movements_unit_cost_snapshot_non_negative",
        ),
        CheckConstraint(
            "is_negative_override = false OR "
            "(override_reason IS NOT NULL AND length(btrim(override_reason)) > 0)",
            name="ck_stock_movements_negative_override_reason_required",
        ),
        CheckConstraint(
            "movement_type <> 'ADJUST' OR reason_code IS NOT NULL",
            name="ck_stock_movements_adjust_reason_code_required",
        ),
        Index(
            "ix_stock_movements_variant_location_created_at",
            "variant_id",
            "location_id",
            text("created_at DESC"),
        ),
        Index("ix_stock_movements_created_at", text("created_at DESC")),
        Index(
            "ix_stock_movements_transfer_group_id",
            "transfer_group_id",
            postgresql_where=text("transfer_group_id IS NOT NULL"),
        ),
        Index(
            "ix_stock_movements_negative_override",
            "is_negative_override",
            postgresql_where=text("is_negative_override = true"),
        ),
    )

    id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True),
        primary_key=True,
        default=uuid.uuid4,
    )
    variant_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey("product_variants.id"),
        nullable=False,
    )
    location_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey("locations.id"),
        nullable=False,
    )
    movement_type: Mapped[MovementType] = mapped_column(
        SAEnum(MovementType, name="movement_type", native_enum=True),
        nullable=False,
    )
    quantity_delta: Mapped[int] = mapped_column(Integer, nullable=False)
    balance_after: Mapped[int] = mapped_column(Integer, nullable=False)
    unit_cost_snapshot: Mapped[Decimal] = mapped_column(Numeric(12, 4), nullable=False)
    reason_code: Mapped[ReasonCode | None] = mapped_column(
        SAEnum(ReasonCode, name="reason_code", native_enum=True),
        nullable=True,
    )
    notes: Mapped[str | None] = mapped_column(Text, nullable=True)
    reference_type: Mapped[ReferenceType] = mapped_column(
        SAEnum(ReferenceType, name="reference_type", native_enum=True),
        nullable=False,
    )
    reference_id: Mapped[str | None] = mapped_column(Text, nullable=True)
    transfer_group_id: Mapped[uuid.UUID | None] = mapped_column(UUID(as_uuid=True), nullable=True)
    is_negative_override: Mapped[bool] = mapped_column(
        Boolean,
        nullable=False,
        default=False,
        server_default=text("false"),
    )
    override_reason: Mapped[str | None] = mapped_column(Text, nullable=True)
    created_by: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey("users.id"),
        nullable=False,
    )
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        nullable=False,
        server_default=func.now(),
    )
