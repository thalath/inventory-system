"""Create M1 auth, catalog, inventory ledger, audit, and idempotency schema.

Revision ID: 0002_m1_ledger_auth_schema
Revises: 0001_init_org_settings
Create Date: 2026-12-10 00:00:00.000000
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

# revision identifiers, used by Alembic.
revision: str = "0002_m1_ledger_auth_schema"
down_revision: str | Sequence[str] | None = "0001_init_org_settings"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

user_role_enum = postgresql.ENUM(
    "ADMIN",
    "MANAGER",
    "STAFF",
    name="user_role",
    create_type=False,
)
catalog_status_enum = postgresql.ENUM(
    "ACTIVE",
    "ARCHIVED",
    name="catalog_status",
    create_type=False,
)
movement_type_enum = postgresql.ENUM(
    "RECEIVE",
    "DEDUCT",
    "ADJUST",
    "TRANSFER_OUT",
    "TRANSFER_IN",
    name="movement_type",
    create_type=False,
)
reason_code_enum = postgresql.ENUM(
    "DAMAGED",
    "LOST_SHRINKAGE",
    "FOUND",
    "DATA_CORRECTION",
    "WRITE_OFF",
    name="reason_code",
    create_type=False,
)
reference_type_enum = postgresql.ENUM(
    "PO",
    "MANUAL",
    "CSV",
    "TRANSFER",
    name="reference_type",
    create_type=False,
)


def upgrade() -> None:
    bind = op.get_bind()
    user_role_enum.create(bind, checkfirst=True)
    catalog_status_enum.create(bind, checkfirst=True)
    movement_type_enum.create(bind, checkfirst=True)
    reason_code_enum.create(bind, checkfirst=True)
    reference_type_enum.create(bind, checkfirst=True)

    op.create_table(
        "users",
        sa.Column("id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("email", sa.Text(), nullable=False),
        sa.Column("password_hash", sa.Text(), nullable=False),
        sa.Column("full_name", sa.Text(), nullable=False),
        sa.Column("role", user_role_enum, nullable=False),
        sa.Column(
            "is_active",
            sa.Boolean(),
            nullable=False,
            server_default=sa.text("true"),
        ),
        sa.Column(
            "failed_login_attempts",
            sa.Integer(),
            nullable=False,
            server_default=sa.text("0"),
        ),
        sa.Column("locked_until", sa.DateTime(timezone=True), nullable=True),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            nullable=False,
            server_default=sa.text("now()"),
        ),
        sa.Column(
            "updated_at",
            sa.DateTime(timezone=True),
            nullable=False,
            server_default=sa.text("now()"),
        ),
        sa.PrimaryKeyConstraint("id"),
    )
    op.create_index(
        "uq_users_lower_email",
        "users",
        [sa.text("lower(email)")],
        unique=True,
    )

    op.create_table(
        "refresh_tokens",
        sa.Column("id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("user_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("token_hash", sa.Text(), nullable=False),
        sa.Column("expires_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("revoked_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("user_agent", sa.Text(), nullable=True),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            nullable=False,
            server_default=sa.text("now()"),
        ),
        sa.ForeignKeyConstraint(["user_id"], ["users.id"], ondelete="CASCADE"),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint("token_hash"),
    )
    op.create_index("ix_refresh_tokens_user_id", "refresh_tokens", ["user_id"])

    op.create_table(
        "locations",
        sa.Column("id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("code", sa.Text(), nullable=False),
        sa.Column("name", sa.Text(), nullable=False),
        sa.Column("address", sa.Text(), nullable=True),
        sa.Column(
            "is_active",
            sa.Boolean(),
            nullable=False,
            server_default=sa.text("true"),
        ),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            nullable=False,
            server_default=sa.text("now()"),
        ),
        sa.Column(
            "updated_at",
            sa.DateTime(timezone=True),
            nullable=False,
            server_default=sa.text("now()"),
        ),
        sa.PrimaryKeyConstraint("id"),
    )
    op.create_index(
        "uq_locations_lower_code",
        "locations",
        [sa.text("lower(code)")],
        unique=True,
    )

    op.create_table(
        "products",
        sa.Column("id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("name", sa.Text(), nullable=False),
        sa.Column("description", sa.Text(), nullable=True),
        sa.Column("category", sa.Text(), nullable=True),
        sa.Column("brand", sa.Text(), nullable=True),
        sa.Column(
            "option_dimensions_json",
            postgresql.JSONB(astext_type=sa.Text()),
            nullable=False,
            server_default=sa.text("'[]'::jsonb"),
        ),
        sa.Column(
            "status",
            catalog_status_enum,
            nullable=False,
            server_default=sa.text("'ACTIVE'"),
        ),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            nullable=False,
            server_default=sa.text("now()"),
        ),
        sa.Column(
            "updated_at",
            sa.DateTime(timezone=True),
            nullable=False,
            server_default=sa.text("now()"),
        ),
        sa.PrimaryKeyConstraint("id"),
    )
    op.create_index(
        "ix_products_category_status",
        "products",
        ["category", "status"],
    )

    op.create_table(
        "product_variants",
        sa.Column("id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("product_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("sku", sa.Text(), nullable=False),
        sa.Column("barcode", sa.Text(), nullable=True),
        sa.Column(
            "attributes_json",
            postgresql.JSONB(astext_type=sa.Text()),
            nullable=False,
            server_default=sa.text("'{}'::jsonb"),
        ),
        sa.Column(
            "is_default",
            sa.Boolean(),
            nullable=False,
            server_default=sa.text("false"),
        ),
        sa.Column(
            "unit_cost",
            sa.Numeric(precision=12, scale=4),
            nullable=False,
            server_default=sa.text("0"),
        ),
        sa.Column(
            "status",
            catalog_status_enum,
            nullable=False,
            server_default=sa.text("'ACTIVE'"),
        ),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            nullable=False,
            server_default=sa.text("now()"),
        ),
        sa.Column(
            "updated_at",
            sa.DateTime(timezone=True),
            nullable=False,
            server_default=sa.text("now()"),
        ),
        sa.CheckConstraint(
            "unit_cost >= 0",
            name="ck_product_variants_unit_cost_non_negative",
        ),
        sa.ForeignKeyConstraint(["product_id"], ["products.id"]),
        sa.PrimaryKeyConstraint("id"),
    )
    op.create_index(
        "uq_product_variants_lower_sku",
        "product_variants",
        [sa.text("lower(sku)")],
        unique=True,
    )
    op.create_index(
        "uq_product_variants_barcode_not_null",
        "product_variants",
        ["barcode"],
        unique=True,
        postgresql_where=sa.text("barcode IS NOT NULL"),
    )
    op.create_index(
        "ix_product_variants_product_id",
        "product_variants",
        ["product_id"],
    )

    op.create_table(
        "inventory_balances",
        sa.Column("id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("variant_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("location_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column(
            "on_hand_qty",
            sa.Integer(),
            nullable=False,
            server_default=sa.text("0"),
        ),
        sa.Column(
            "reorder_point",
            sa.Integer(),
            nullable=False,
            server_default=sa.text("0"),
        ),
        sa.Column("target_stock_level", sa.Integer(), nullable=True),
        sa.Column("low_stock_alerted_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column(
            "updated_at",
            sa.DateTime(timezone=True),
            nullable=False,
            server_default=sa.text("now()"),
        ),
        sa.CheckConstraint(
            "reorder_point >= 0",
            name="ck_inventory_balances_reorder_non_negative",
        ),
        sa.CheckConstraint(
            "target_stock_level IS NULL OR target_stock_level >= reorder_point",
            name="ck_inventory_balances_target_gte_reorder",
        ),
        sa.ForeignKeyConstraint(["location_id"], ["locations.id"]),
        sa.ForeignKeyConstraint(["variant_id"], ["product_variants.id"]),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint(
            "variant_id",
            "location_id",
            name="uq_inventory_balances_variant_location",
        ),
    )

    op.create_table(
        "stock_movements",
        sa.Column("id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("variant_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("location_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("movement_type", movement_type_enum, nullable=False),
        sa.Column("quantity_delta", sa.Integer(), nullable=False),
        sa.Column("balance_after", sa.Integer(), nullable=False),
        sa.Column(
            "unit_cost_snapshot",
            sa.Numeric(precision=12, scale=4),
            nullable=False,
        ),
        sa.Column("reason_code", reason_code_enum, nullable=True),
        sa.Column("notes", sa.Text(), nullable=True),
        sa.Column("reference_type", reference_type_enum, nullable=False),
        sa.Column("reference_id", sa.Text(), nullable=True),
        sa.Column("transfer_group_id", postgresql.UUID(as_uuid=True), nullable=True),
        sa.Column(
            "is_negative_override",
            sa.Boolean(),
            nullable=False,
            server_default=sa.text("false"),
        ),
        sa.Column("override_reason", sa.Text(), nullable=True),
        sa.Column("created_by", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            nullable=False,
            server_default=sa.text("now()"),
        ),
        sa.CheckConstraint(
            "quantity_delta <> 0",
            name="ck_stock_movements_quantity_delta_nonzero",
        ),
        sa.CheckConstraint(
            "unit_cost_snapshot >= 0",
            name="ck_stock_movements_unit_cost_snapshot_non_negative",
        ),
        sa.CheckConstraint(
            "is_negative_override = false OR "
            "(override_reason IS NOT NULL AND length(btrim(override_reason)) > 0)",
            name="ck_stock_movements_negative_override_reason_required",
        ),
        sa.CheckConstraint(
            "movement_type <> 'ADJUST' OR reason_code IS NOT NULL",
            name="ck_stock_movements_adjust_reason_code_required",
        ),
        sa.ForeignKeyConstraint(["created_by"], ["users.id"]),
        sa.ForeignKeyConstraint(["location_id"], ["locations.id"]),
        sa.ForeignKeyConstraint(["variant_id"], ["product_variants.id"]),
        sa.PrimaryKeyConstraint("id"),
    )
    op.create_index(
        "ix_stock_movements_variant_location_created_at",
        "stock_movements",
        ["variant_id", "location_id", sa.text("created_at DESC")],
    )
    op.create_index(
        "ix_stock_movements_created_at",
        "stock_movements",
        [sa.text("created_at DESC")],
    )
    op.create_index(
        "ix_stock_movements_transfer_group_id",
        "stock_movements",
        ["transfer_group_id"],
        postgresql_where=sa.text("transfer_group_id IS NOT NULL"),
    )
    op.create_index(
        "ix_stock_movements_negative_override",
        "stock_movements",
        ["is_negative_override"],
        postgresql_where=sa.text("is_negative_override = true"),
    )

    op.create_table(
        "audit_logs",
        sa.Column("id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("actor_user_id", postgresql.UUID(as_uuid=True), nullable=True),
        sa.Column("action", sa.Text(), nullable=False),
        sa.Column("entity_type", sa.Text(), nullable=False),
        sa.Column("entity_id", sa.Text(), nullable=False),
        sa.Column(
            "before_json",
            postgresql.JSONB(astext_type=sa.Text()),
            nullable=True,
        ),
        sa.Column(
            "after_json",
            postgresql.JSONB(astext_type=sa.Text()),
            nullable=True,
        ),
        sa.Column(
            "metadata_json",
            postgresql.JSONB(astext_type=sa.Text()),
            nullable=True,
        ),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            nullable=False,
            server_default=sa.text("now()"),
        ),
        sa.ForeignKeyConstraint(["actor_user_id"], ["users.id"]),
        sa.PrimaryKeyConstraint("id"),
    )
    op.create_index(
        "ix_audit_logs_entity_created_at",
        "audit_logs",
        ["entity_type", "entity_id", sa.text("created_at DESC")],
    )
    op.create_index(
        "ix_audit_logs_actor_created_at",
        "audit_logs",
        ["actor_user_id", sa.text("created_at DESC")],
    )
    op.create_index(
        "ix_audit_logs_created_at",
        "audit_logs",
        [sa.text("created_at DESC")],
    )

    op.create_table(
        "idempotency_keys",
        sa.Column("key", sa.Text(), nullable=False),
        sa.Column("user_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("endpoint", sa.Text(), nullable=False),
        sa.Column("response_status", sa.Integer(), nullable=False),
        sa.Column(
            "response_body",
            postgresql.JSONB(astext_type=sa.Text()),
            nullable=False,
        ),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            nullable=False,
            server_default=sa.text("now()"),
        ),
        sa.ForeignKeyConstraint(["user_id"], ["users.id"]),
        sa.PrimaryKeyConstraint("key"),
    )
    op.create_index(
        "ix_idempotency_keys_created_at",
        "idempotency_keys",
        ["created_at"],
    )

    op.execute(
        """
        CREATE OR REPLACE FUNCTION prevent_ledger_mutation()
        RETURNS trigger
        LANGUAGE plpgsql
        AS $$
        BEGIN
            RAISE EXCEPTION 'Append-only table "%" does not allow % operations',
                TG_TABLE_NAME, TG_OP
                USING ERRCODE = '42501';
        END;
        $$;
        """
    )
    op.execute(
        """
        CREATE TRIGGER trg_stock_movements_prevent_mutation
        BEFORE UPDATE OR DELETE ON stock_movements
        FOR EACH ROW
        EXECUTE FUNCTION prevent_ledger_mutation();
        """
    )
    op.execute(
        """
        CREATE TRIGGER trg_audit_logs_prevent_mutation
        BEFORE UPDATE OR DELETE ON audit_logs
        FOR EACH ROW
        EXECUTE FUNCTION prevent_ledger_mutation();
        """
    )


def downgrade() -> None:
    op.execute(
        "DROP TRIGGER IF EXISTS trg_audit_logs_prevent_mutation ON audit_logs;"
    )
    op.execute(
        "DROP TRIGGER IF EXISTS trg_stock_movements_prevent_mutation ON stock_movements;"
    )
    op.execute("DROP FUNCTION IF EXISTS prevent_ledger_mutation();")

    op.drop_index("ix_idempotency_keys_created_at", table_name="idempotency_keys")
    op.drop_table("idempotency_keys")

    op.drop_index("ix_audit_logs_created_at", table_name="audit_logs")
    op.drop_index("ix_audit_logs_actor_created_at", table_name="audit_logs")
    op.drop_index("ix_audit_logs_entity_created_at", table_name="audit_logs")
    op.drop_table("audit_logs")

    op.drop_index("ix_stock_movements_negative_override", table_name="stock_movements")
    op.drop_index("ix_stock_movements_transfer_group_id", table_name="stock_movements")
    op.drop_index("ix_stock_movements_created_at", table_name="stock_movements")
    op.drop_index(
        "ix_stock_movements_variant_location_created_at",
        table_name="stock_movements",
    )
    op.drop_table("stock_movements")

    op.drop_table("inventory_balances")

    op.drop_index("ix_product_variants_product_id", table_name="product_variants")
    op.drop_index("uq_product_variants_barcode_not_null", table_name="product_variants")
    op.drop_index("uq_product_variants_lower_sku", table_name="product_variants")
    op.drop_table("product_variants")

    op.drop_index("ix_products_category_status", table_name="products")
    op.drop_table("products")

    op.drop_index("uq_locations_lower_code", table_name="locations")
    op.drop_table("locations")

    op.drop_index("ix_refresh_tokens_user_id", table_name="refresh_tokens")
    op.drop_table("refresh_tokens")

    op.drop_index("uq_users_lower_email", table_name="users")
    op.drop_table("users")

    bind = op.get_bind()
    reference_type_enum.drop(bind, checkfirst=True)
    reason_code_enum.drop(bind, checkfirst=True)
    movement_type_enum.drop(bind, checkfirst=True)
    catalog_status_enum.drop(bind, checkfirst=True)
    user_role_enum.drop(bind, checkfirst=True)
