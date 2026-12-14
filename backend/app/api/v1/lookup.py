import uuid
from typing import Annotated

from fastapi import APIRouter, Depends, Query
from sqlalchemy.orm import Session

from app.core.db import get_db
from app.core.deps import get_current_user
from app.models.user import User
from app.schemas.lookup import (
    LocationsListResponse,
    PaginatedMovementsResponse,
    ProductsListResponse,
)
from app.services.lookup import LookupService

router = APIRouter(tags=["lookup"])


@router.get("/locations", response_model=LocationsListResponse)
def list_locations(
    _current_user: Annotated[User, Depends(get_current_user)],
    db: Annotated[Session, Depends(get_db)],
) -> LocationsListResponse:
    return LookupService.list_locations(db)


@router.get("/products", response_model=ProductsListResponse)
def list_products(
    _current_user: Annotated[User, Depends(get_current_user)],
    db: Annotated[Session, Depends(get_db)],
    page: Annotated[int, Query(ge=1)] = 1,
    page_size: Annotated[int, Query(ge=1, le=200)] = 50,
) -> ProductsListResponse:
    return LookupService.list_products(db, page=page, page_size=page_size)


@router.get("/movements", response_model=PaginatedMovementsResponse)
def list_movements(
    _current_user: Annotated[User, Depends(get_current_user)],
    db: Annotated[Session, Depends(get_db)],
    page: Annotated[int, Query(ge=1)] = 1,
    page_size: Annotated[int, Query(ge=1, le=200)] = 50,
    variant_id: uuid.UUID | None = None,
    location_id: uuid.UUID | None = None,
) -> PaginatedMovementsResponse:
    return LookupService.list_movements(
        db,
        page=page,
        page_size=page_size,
        variant_id=variant_id,
        location_id=location_id,
    )
