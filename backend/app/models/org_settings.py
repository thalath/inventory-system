from datetime import datetime

from sqlalchemy import CheckConstraint, DateTime, Integer, String, func
from sqlalchemy.orm import Mapped, mapped_column

from app.core.db import Base


class OrgSettings(Base):
    __tablename__ = "org_settings"
    __table_args__ = (
        CheckConstraint("id = 1", name="ck_org_settings_singleton"),
        CheckConstraint(
            "max_active_locations > 0",
            name="ck_org_settings_max_active_locations_positive",
        ),
    )

    id: Mapped[int] = mapped_column(Integer, primary_key=True, default=1)
    org_name: Mapped[str] = mapped_column(
        String(255),
        nullable=False,
        default="Default Organization",
        server_default="Default Organization",
    )
    base_currency: Mapped[str] = mapped_column(
        String(3),
        nullable=False,
        default="USD",
        server_default="USD",
    )
    max_active_locations: Mapped[int] = mapped_column(
        Integer,
        nullable=False,
        default=3,
        server_default="3",
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        nullable=False,
        server_default=func.now(),
        onupdate=func.now(),
    )
