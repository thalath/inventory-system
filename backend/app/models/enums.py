from enum import StrEnum


class UserRole(StrEnum):
    ADMIN = "ADMIN"
    MANAGER = "MANAGER"
    STAFF = "STAFF"


class CatalogStatus(StrEnum):
    ACTIVE = "ACTIVE"
    ARCHIVED = "ARCHIVED"


class MovementType(StrEnum):
    RECEIVE = "RECEIVE"
    DEDUCT = "DEDUCT"
    ADJUST = "ADJUST"
    TRANSFER_OUT = "TRANSFER_OUT"
    TRANSFER_IN = "TRANSFER_IN"


class ReasonCode(StrEnum):
    DAMAGED = "DAMAGED"
    LOST_SHRINKAGE = "LOST_SHRINKAGE"
    FOUND = "FOUND"
    DATA_CORRECTION = "DATA_CORRECTION"
    WRITE_OFF = "WRITE_OFF"


class ReferenceType(StrEnum):
    PO = "PO"
    MANUAL = "MANUAL"
    CSV = "CSV"
    TRANSFER = "TRANSFER"
