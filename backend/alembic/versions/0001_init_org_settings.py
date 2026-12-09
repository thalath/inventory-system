"""Initialize org_settings singleton table.

Revision ID: 0001_init_org_settings
Revises:
Create Date: 2026-12-09 00:00:00.000000
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

# revision identifiers, used by Alembic.
revision: str = "0001_init_org_settings"
down_revision: str | Sequence[str] | None = None
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    org_settings = op.create_table(
        "org_settings",
        sa.Column("id", sa.Integer(), nullable=False),
        sa.Column(
            "org_name",
            sa.String(length=255),
            nullable=False,
            server_default="Default Organization",
        ),
        sa.Column(
            "base_currency",
            sa.String(length=3),
            nullable=False,
            server_default="USD",
        ),
        sa.Column(
            "max_active_locations",
            sa.Integer(),
            nullable=False,
            server_default="3",
        ),
        sa.Column(
            "updated_at",
            sa.DateTime(timezone=True),
            nullable=False,
            server_default=sa.text("now()"),
        ),
        sa.CheckConstraint("id = 1", name="ck_org_settings_singleton"),
        sa.CheckConstraint(
            "max_active_locations > 0",
            name="ck_org_settings_max_active_locations_positive",
        ),
        sa.PrimaryKeyConstraint("id"),
    )

    op.bulk_insert(
        org_settings,
        [
            {
                "id": 1,
                "org_name": "Default Organization",
                "base_currency": "USD",
                "max_active_locations": 3,
            }
        ],
    )


def downgrade() -> None:
    op.drop_table("org_settings")
