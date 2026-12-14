import uuid
from datetime import datetime
from decimal import Decimal

from pydantic import BaseModel, ConfigDict, Field, field_validator

from app.models.enums import MovementType, ReasonCode, ReferenceType


class ReceiveRequest(BaseModel):
    variant_id: uuid.UUID
    location_id: uuid.UUID
    quantity: int = Field(gt=0)
    unit_cost: Decimal | None = Field(default=None, ge=Decimal("0"))
    notes: str | None = Field(default=None, max_length=1000)
    reference_id: str | None = Field(default=None, max_length=128)


class DeductRequest(BaseModel):
    variant_id: uuid.UUID
    location_id: uuid.UUID
    quantity: int = Field(gt=0)
    notes: str | None = Field(default=None, max_length=1000)
    reference_id: str | None = Field(default=None, max_length=128)
    allow_negative_override: bool = False
    override_reason: str | None = Field(default=None, max_length=500)


class AdjustRequest(BaseModel):
    variant_id: uuid.UUID
    location_id: uuid.UUID
    quantity_delta: int
    reason_code: ReasonCode
    notes: str = Field(min_length=1, max_length=1000)
    allow_negative_override: bool = False
    override_reason: str | None = Field(default=None, max_length=500)

    @field_validator("quantity_delta")
    @classmethod
    def validate_nonzero_delta(cls, value: int) -> int:
        if value == 0:
            raise ValueError("quantity_delta must not be zero.")
        return value


class TransferRequest(BaseModel):
    variant_id: uuid.UUID
    source_location_id: uuid.UUID
    dest_location_id: uuid.UUID
    quantity: int = Field(gt=0)
    notes: str | None = Field(default=None, max_length=1000)
    allow_negative_override: bool = False
    override_reason: str | None = Field(default=None, max_length=500)


class MovementDetail(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    variant_id: uuid.UUID
    location_id: uuid.UUID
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
    created_at: datetime


class MovementResultResponse(BaseModel):
    movement: MovementDetail
    on_hand_qty: int
    unit_cost: Decimal


class TransferResultResponse(BaseModel):
    transfer_group_id: uuid.UUID
    outbound_movement: MovementDetail
    inbound_movement: MovementDetail
    source_on_hand_qty: int
    dest_on_hand_qty: int
    unit_cost: Decimal
