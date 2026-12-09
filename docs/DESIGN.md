# System Design Document: Inventory Management System (IMS) — Lean v1

| Field | Value |
| :--- | :--- |
| **Product** | Inventory Management System (IMS) — Lean v1 |
| **Status** | Approved Stack — Engineering Design |
| **Source PRD** | [PRD.md](./PRD.md) |
| **Selected Stack** | FastAPI (Python 3.12) + Next.js (React/TypeScript) + PostgreSQL 16 |
| **Team / Timeline / Hosting** | 1–3 Engineers · 6–10 Week MVP · Single-Org Docker Compose (VPS or PaaS) |
| **Last Updated** | 2026-12-09 |

---

## 1. Architecture Overview

### 1.1 Tech Stack Decisions & Rationale

| Layer | Technology | Rationale |
| :--- | :--- | :--- |
| **Backend API** | **FastAPI** (Python 3.12), SQLAlchemy 2.0 (async/sync), Alembic, Pydantic v2 | Matches [PRD.md](./PRD.md) §6.1; native Python `Decimal` ensures exact Moving Weighted Average (MWA) costing; automatic OpenAPI 3.1 spec drives typed frontend client generation. |
| **Frontend Web** | **Next.js 15** (App Router, TypeScript), Tailwind CSS, shadcn/ui, TanStack Query & TanStack Table | Rich interactive tables (10k SKUs), stateful multi-line keyboard-wedge barcode scan carts, responsive desktop (`>=1280px`) and mobile (`>=375px`) layouts. |
| **Database** | **PostgreSQL 16** (`pg_trgm` extension) | ACID transactions, `SELECT ... FOR UPDATE` row-level locking on `inventory_balances`, append-only triggers for ledger/audit immutability, fast trigram + B-tree search (`<300ms`). |
| **Background Worker** | Dedicated Python **Worker** container (`app.worker`) using PostgreSQL outbox + cron loop | Reuses the backend Docker image with **no Redis broker required**; eliminates duplicate cron fires across multi-worker API instances; drives immediate low-stock alerts & daily digests via Resend/SMTP. |
| **Type Sync (Trade-off Mitigation)** | `openapi-typescript` + `openapi-fetch` | Mitigates the two-language (Python/TS) trade-off by auto-generating TypeScript API types directly from FastAPI's `/openapi.json` in CI and local dev. |
| **Edge & Packaging** | **Docker Compose** + **Caddy 2** (auto-TLS) | Single reproducible stack deployable on a $20–$40/mo Linux VPS or split onto managed PaaS (Railway/Render + Managed Postgres). |

### 1.2 System Topology

```mermaid
flowchart LR
    subgraph Client["Users & Floor Hardware"]
        Desktop["Desktop / Mobile Browser\n(USB/BT Keyboard-Wedge Scanner)"]
    end

    subgraph Edge["Reverse Proxy"]
        Caddy["Caddy 2\n(HTTPS / TLS / Gzip)"]
    end

    subgraph App["Docker Compose Services"]
        Web["Next.js Frontend\n(TypeScript / React)"]
        API["FastAPI Backend\n(Uvicorn / Gunicorn)"]
        Worker["Alert & Digest Worker\n(Python Polling + Cron)"]
    end

    subgraph Data["Persistence & External"]
        PG[("PostgreSQL 16\n(ACID Ledger + Outbox)")]
        SMTP["Email Provider\n(Resend / AWS SES / SMTP)"]
        Backup["Encrypted Daily Backups\n(pg_dump + age/gpg -> S3)"]
    end

    Desktop -->|HTTPS| Caddy
    Caddy -->|/api/*| API
    Caddy -->|/*| Web
    Web -->|SSR/Client REST| API
    API -->|SQLAlchemy + FOR UPDATE| PG
    Worker -->|Poll Outbox & Digest Cron| PG
    Worker -->|HTTPS / SMTP| SMTP
    PG -.->|Daily Cron| Backup
```

---

## 2. Repository Layout

A single monorepo keeps schema, API, generated TypeScript contracts, and Docker deployment in lockstep:

```text
inventory-system/
├── docs/
│   ├── PRD.md
│   └── DESIGN.md
├── backend/
│   ├── alembic/                 # Versioned DB migrations
│   ├── app/
│   │   ├── main.py              # FastAPI app, middleware, exception handlers
│   │   ├── core/                # config, security (Argon2id, JWT), db session, rate limiter
│   │   ├── models/              # SQLAlchemy 2.0 ORM models
│   │   ├── schemas/             # Pydantic v2 request/response DTOs
│   │   ├── api/v1/              # Route modules (auth, users, locations, catalog, movements, pos, alerts, csv, reports, audit)
│   │   ├── services/            # Transactional domain services (ledger, mwa, po, alerts, csv_import, audit)
│   │   └── worker/              # Outbox email dispatcher + daily digest scheduler
│   ├── tests/                   # pytest + testcontainers/Postgres concurrency & ledger tests
│   └── Dockerfile
├── frontend/
│   ├── src/
│   │   ├── app/                 # Next.js App Router pages
│   │   ├── components/          # UI primitives, QuickScanBar, DataTable, DiffDrawer
│   │   ├── hooks/               # useBarcodeScanner, useAuth, React Query hooks
│   │   └── lib/api/             # Generated OpenAPI TypeScript types + fetch client
│   └── Dockerfile
├── infra/
│   ├── Caddyfile
│   └── scripts/backup_pg.sh
└── docker-compose.yml
```

---

## 3. Database Schema & Data Integrity (PostgreSQL 16)

### 3.1 Entity-Relationship Diagram

```mermaid
erDiagram
    users ||--o{ stock_movements : creates
    users ||--o{ purchase_orders : creates
    users ||--o{ audit_logs : performs
    users ||--o{ refresh_tokens : owns
    users ||--o{ csv_import_jobs : initiates

    suppliers ||--o{ products : default_supplier
    suppliers ||--o{ purchase_orders : fulfills

    products ||--|{ product_variants : has
    product_variants ||--o{ inventory_balances : tracked_at
    locations ||--o{ inventory_balances : stores

    product_variants ||--o{ stock_movements : recorded_in
    locations ||--o{ stock_movements : occurs_at

    locations ||--o{ purchase_orders : destination
    purchase_orders ||--|{ purchase_order_items : contains
    product_variants ||--o{ purchase_order_items : ordered_as

    product_variants ||--o{ email_outbox : triggers
    locations ||--o{ email_outbox : scoped_to
```

### 3.2 Core Domain Tables (PRD §5)

| Table | Columns & Constraints | Key Indexes |
| :--- | :--- | :--- |
| `users` | `id` (UUID PK), `email` (CITEXT/TEXT NOT NULL), `password_hash` (TEXT NOT NULL), `full_name` (TEXT NOT NULL), `role` (ENUM `ADMIN`,`MANAGER`,`STAFF`), `is_active` (BOOL DEFAULT true), `failed_login_attempts` (INT DEFAULT 0), `locked_until` (TIMESTAMPTZ), `created_at`, `updated_at` | `UNIQUE (LOWER(email))` |
| `locations` | `id` (UUID PK), `code` (TEXT NOT NULL), `name` (TEXT NOT NULL), `address` (TEXT), `is_active` (BOOL DEFAULT true), `created_at`, `updated_at` | `UNIQUE (LOWER(code))`; app + DB check enforcing max 3 active locations in v1 |
| `suppliers` | `id` (UUID PK), `name` (TEXT NOT NULL), `contact_name` (TEXT), `email` (TEXT), `phone` (TEXT), `address` (TEXT), `lead_time_days` (INT CHECK >= 0), `notes` (TEXT), `is_active` (BOOL DEFAULT true), `created_at`, `updated_at` | `INDEX (is_active, name)` |
| `products` | `id` (UUID PK), `name` (TEXT NOT NULL), `description` (TEXT), `category` (TEXT), `brand` (TEXT), `option_dimensions_json` (JSONB DEFAULT `'[]'`), `default_supplier_id` (UUID FK -> `suppliers`), `status` (ENUM `ACTIVE`,`ARCHIVED`), `created_at`, `updated_at` | `GIN (name gin_trgm_ops)`, `INDEX (category, status)` |
| `product_variants` | `id` (UUID PK), `product_id` (UUID FK -> `products` NOT NULL), `sku` (TEXT NOT NULL), `barcode` (TEXT NULL), `attributes_json` (JSONB DEFAULT `'{}'`), `is_default` (BOOL DEFAULT false), `unit_cost` (`NUMERIC(12,4)` NOT NULL DEFAULT 0 CHECK >= 0), `status` (ENUM `ACTIVE`,`ARCHIVED`), `created_at`, `updated_at` | `UNIQUE (LOWER(sku))`, `UNIQUE (barcode) WHERE barcode IS NOT NULL`, `GIN (sku gin_trgm_ops)`, `INDEX (product_id)` |
| `inventory_balances` | `id` (UUID PK), `variant_id` (UUID FK -> `product_variants` NOT NULL), `location_id` (UUID FK -> `locations` NOT NULL), `on_hand_qty` (INT NOT NULL DEFAULT 0), `reorder_point` (INT NOT NULL DEFAULT 0 CHECK >= 0), `target_stock_level` (INT NULL CHECK (`target_stock_level IS NULL OR target_stock_level >= reorder_point`)), `low_stock_alerted_at` (TIMESTAMPTZ NULL), `updated_at` | `UNIQUE (variant_id, location_id)`, partial index `WHERE reorder_point > 0 AND on_hand_qty <= reorder_point` |
| `stock_movements` *(append-only)* | `id` (UUID PK), `variant_id` (UUID FK NOT NULL), `location_id` (UUID FK NOT NULL), `movement_type` (ENUM `RECEIVE`,`DEDUCT`,`ADJUST`,`TRANSFER_OUT`,`TRANSFER_IN`), `quantity_delta` (INT NOT NULL CHECK `<> 0`), `balance_after` (INT NOT NULL), `unit_cost_snapshot` (`NUMERIC(12,4)` NOT NULL), `reason_code` (ENUM `DAMAGED`,`LOST_SHRINKAGE`,`FOUND`,`DATA_CORRECTION`,`WRITE_OFF` NULL), `notes` (TEXT), `reference_type` (ENUM `PO`,`MANUAL`,`CSV`,`TRANSFER` NOT NULL), `reference_id` (TEXT NULL), `transfer_group_id` (UUID NULL), `is_negative_override` (BOOL NOT NULL DEFAULT false), `override_reason` (TEXT NULL), `created_by` (UUID FK -> `users` NOT NULL), `created_at` (TIMESTAMPTZ NOT NULL DEFAULT now()) | `INDEX (variant_id, location_id, created_at DESC)`, `INDEX (created_at DESC)`, `INDEX (transfer_group_id) WHERE transfer_group_id IS NOT NULL`, `INDEX (is_negative_override) WHERE is_negative_override = true` |
| `purchase_orders` | `id` (UUID PK), `po_number` (TEXT NOT NULL UNIQUE), `supplier_id` (UUID FK -> `suppliers` NOT NULL), `destination_location_id` (UUID FK -> `locations` NOT NULL), `status` (ENUM `DRAFT`,`ORDERED`,`PARTIALLY_RECEIVED`,`RECEIVED`,`CANCELLED`), `expected_date` (DATE), `notes` (TEXT), `closed_short_reason` (TEXT NULL), `created_by` (UUID FK -> `users`), `created_at`, `updated_at` | `INDEX (status, destination_location_id)`, `INDEX (supplier_id, created_at DESC)` |
| `purchase_order_items` | `id` (UUID PK), `purchase_order_id` (UUID FK -> `purchase_orders` ON DELETE CASCADE), `variant_id` (UUID FK -> `product_variants` NOT NULL), `ordered_qty` (INT NOT NULL CHECK > 0), `received_qty` (INT NOT NULL DEFAULT 0 CHECK >= 0), `unit_cost` (`NUMERIC(12,4)` NOT NULL CHECK >= 0) | `UNIQUE (purchase_order_id, variant_id)`, `INDEX (variant_id)` |
| `audit_logs` *(append-only)* | `id` (UUID PK), `actor_user_id` (UUID FK -> `users` NULL), `action` (TEXT NOT NULL), `entity_type` (TEXT NOT NULL), `entity_id` (TEXT NOT NULL), `before_json` (JSONB), `after_json` (JSONB), `metadata_json` (JSONB), `created_at` (TIMESTAMPTZ NOT NULL DEFAULT now()) | `INDEX (entity_type, entity_id, created_at DESC)`, `INDEX (actor_user_id, created_at DESC)`, `INDEX (created_at DESC)` |

### 3.3 Supporting Operational Tables

| Table | Purpose & Key Columns |
| :--- | :--- |
| `org_settings` | Singleton org config: `id` (INT PK CHECK `id = 1`), `org_name`, `base_currency` (default `USD`), `max_active_locations` (default `3`), `updated_at`. |
| `alert_configs` | Singleton alert policy: `id` (INT PK CHECK `id = 1`), `immediate_enabled` (BOOL), `daily_digest_enabled` (BOOL), `digest_hour_utc` (SMALLINT 0–23), `recipient_emails` (JSONB array), `last_digest_sent_at` (TIMESTAMPTZ), `updated_at`. |
| `email_outbox` | Transactional alert queue: `id`, `event_type` (`IMMEDIATE_LOW_STOCK`,`DAILY_DIGEST`,`PASSWORD_RESET`), `variant_id` (NULL), `location_id` (NULL), `payload_json`, `status` (`PENDING`,`SENT`,`FAILED`), `attempts`, `next_retry_at`, `last_error`, `created_at`, `sent_at`. |
| `refresh_tokens` | Rotating session tokens: `id`, `user_id` (FK), `token_hash` (UNIQUE), `expires_at`, `revoked_at`, `user_agent`, `created_at`. |
| `password_reset_tokens` | Time-boxed reset links (1h TTL): `id`, `user_id` (FK), `token_hash` (UNIQUE), `expires_at`, `used_at`, `created_at`. |
| `csv_import_jobs` | Dry-run preview staging: `id`, `import_type` (`CATALOG`,`STOCK_OUT`), `filename`, `status` (`PREVIEWED`,`COMMITTED`,`EXPIRED`,`FAILED`), `total_rows`, `valid_rows`, `error_rows`, `preview_json` (validated payload + row errors), `created_by`, `created_at`, `committed_at`. |
| `idempotency_keys` | Prevents duplicate movement/receive commits on mobile network retries: `key` (PK), `user_id`, `endpoint`, `response_status`, `response_body` (JSONB), `created_at` (24h TTL cleanup). |

### 3.4 Immutability & Database-Level Safeguards

- **Append-Only Triggers:** A PostgreSQL `BEFORE UPDATE OR DELETE` trigger function `prevent_ledger_mutation()` is attached to both `stock_movements` and `audit_logs`, raising `ERRCODE = '42501'` if any code path attempts to modify or delete history.
- **Check Constraints:** Enforce `quantity_delta <> 0`, `reorder_point >= 0`, `target_stock_level >= reorder_point`, `unit_cost >= 0`, and `is_negative_override = false OR override_reason IS NOT NULL`.
- **On-Order Derivation:** `on_order_qty` for `(variant_id, location_id)` is computed live (or via a SQL view `v_on_order_by_variant_location`) as:
  ```sql
  SELECT poi.variant_id, po.destination_location_id AS location_id,
         COALESCE(SUM(GREATEST(poi.ordered_qty - poi.received_qty, 0)), 0) AS on_order_qty
  FROM purchase_order_items poi
  JOIN purchase_orders po ON po.id = poi.purchase_order_id
  WHERE po.status IN ('ORDERED', 'PARTIALLY_RECEIVED')
  GROUP BY poi.variant_id, po.destination_location_id;
  ```
  Deriving `on_order_qty` directly from PO items prevents sync drift between POs and balances.

---

## 4. Core Domain Algorithms & Concurrency

### 4.1 Atomic Stock Movement & Locking Protocol

Every stock movement (`RECEIVE`, `DEDUCT`, `ADJUST`, `TRANSFER`, `PO_RECEIVE`, `CSV_STOCK_OUT`) executes through a single **`LedgerService.record_movement()`** entry point inside one ACID transaction:

1. **Pre-Validation:** Verify variant `status == 'ACTIVE'`, location `is_active == True`, and role permissions (e.g., `ADJUST` and `allow_negative_override` require `ADMIN` or `MANAGER`).
2. **Ensure Balance Row Exists:** `INSERT INTO inventory_balances (variant_id, location_id, on_hand_qty) VALUES (...) ON CONFLICT DO NOTHING`.
3. **Deterministic Row Locking (Deadlock Prevention):**
   - For `RECEIVE`: Lock `product_variants` row (`SELECT ... FOR UPDATE`), then lock all `inventory_balances` rows for `variant_id` ordered by `location_id ASC` (`SELECT ... FOR UPDATE`) so global `Q_curr` is exact during MWA calculation.
   - For `DEDUCT` / `ADJUST`: Lock the target `(variant_id, location_id)` row in `inventory_balances` (`SELECT ... FOR UPDATE`).
   - For `TRANSFER`: Sort `[source_location_id, dest_location_id]` by UUID ascending and lock both rows in that exact order (`SELECT ... FOR UPDATE`), eliminating AB-BA deadlocks under concurrent floor transfers.
4. **Negative-Stock Policy Check:**
   - Compute `new_qty = current_qty + quantity_delta`.
   - If `new_qty < 0`:
     - If user is `STAFF` -> HTTP `403 Forbidden`.
     - If `allow_negative_override` is false -> HTTP `409 Conflict` with `{ code: "NEGATIVE_STOCK_BLOCKED", on_hand_qty, requested_delta }`.
     - If `allow_negative_override` is true and `override_reason` is non-blank -> allow and stamp `is_negative_override = true`.
5. **MWA Cost Calculation (Python `Decimal`, `ROUND_HALF_UP` to 4 decimals):**
   - If `movement_type == RECEIVE` (`Q_in > 0`, `C_in >= 0`):
     - `Q_curr = max(0, SUM(on_hand_qty across all locations before receipt))`
     - `C_new = C_in` if `Q_curr <= 0` else `((Q_curr * C_curr) + (Q_in * C_in)) / (Q_curr + Q_in)`
     - Update `product_variants.unit_cost = C_new`; set `unit_cost_snapshot = C_in` (or receipt cost; `C_new` persisted on variant).
   - For all other movement types: keep `product_variants.unit_cost` unchanged; set `unit_cost_snapshot = product_variants.unit_cost`.
6. **Persist Balance, Append Ledger & Write Audit Log:**
   - Update `inventory_balances.on_hand_qty = new_qty`.
   - Insert immutable row(s) into `stock_movements` (transfers insert paired `TRANSFER_OUT` and `TRANSFER_IN` rows sharing a generated `transfer_group_id`).
   - Insert immutable row into `audit_logs` inside the **same transaction**.
7. **Alert State Transition & Deduplication (Same Transaction):**
   - If `reorder_point > 0` and `new_qty <= reorder_point` and `low_stock_alerted_at IS NULL`:
     - If `alert_configs.immediate_enabled` is true, insert a `PENDING` row into `email_outbox` and set `low_stock_alerted_at = now()`.
   - If `new_qty > reorder_point` and `low_stock_alerted_at IS NOT NULL`:
     - Reset `low_stock_alerted_at = NULL` so future drops below threshold alert again.

### 4.2 Purchase Order Lifecycle & Receiving

```mermaid
stateDiagram-v2
    [*] --> DRAFT
    DRAFT --> ORDERED: Manager/Admin submits PO
    DRAFT --> CANCELLED: Manager/Admin cancels
    ORDERED --> CANCELLED: Manager/Admin cancels (if total received_qty == 0)
    ORDERED --> PARTIALLY_RECEIVED: Partial receipt logged
    ORDERED --> RECEIVED: Full receipt logged
    PARTIALLY_RECEIVED --> PARTIALLY_RECEIVED: Additional partial receipt
    PARTIALLY_RECEIVED --> RECEIVED: Final receipt OR Manager/Admin closes short
```

- **Receiving Flow (`POST /api/v1/purchase-orders/{id}/receive`):**
  - Accepts `items: [{ po_item_id, received_qty, unit_cost_override? }]`, `confirm_over_receive: bool`.
  - Locks `purchase_orders` row (`FOR UPDATE`), verifies status is `ORDERED` or `PARTIALLY_RECEIVED`.
  - If any line has `item.received_qty + incoming_qty > item.ordered_qty`:
    - If `!confirm_over_receive`, returns `409 OVER_RECEIVE_REQUIRES_CONFIRMATION` with line breakdown.
    - If `confirm_over_receive` and user is `STAFF`, returns `403 Forbidden` (Manager/Admin required).
  - Calls `LedgerService.record_movement(RECEIVE, reference_type='PO', reference_id=po.po_number)` for each received line inside the same transaction, increments `purchase_order_items.received_qty`, recalculates MWA cost, and auto-transitions PO status (`RECEIVED` if all lines `received_qty >= ordered_qty`, else `PARTIALLY_RECEIVED`).

### 4.3 Two-Phase CSV Import Pipeline

1. **Preview (`POST /api/v1/imports/{catalog|stock-out}/preview`):**
   - Streams uploaded UTF-8 CSV (max 10 MB / 10,000 rows), validates headers and every row using Pydantic schemas + batch DB lookups (existing SKUs, barcodes, locations, current `on_hand_qty` projected across cumulative rows in the file).
   - Stores summary + row-level error report in `csv_import_jobs` (`status = PREVIEWED`, 2-hour expiry) and returns `{ job_id, total_rows, valid_rows, error_rows, errors[] }`.
2. **Commit (`POST /api/v1/imports/{job_id}/commit`):**
   - Rejects if `error_rows > 0` under default `all_or_nothing = true`.
   - Re-validates constraints inside a single ACID transaction (acquiring `FOR UPDATE` locks on all affected balances sorted by `(variant_id, location_id)`), executes catalog upserts + `RECEIVE`/`DEDUCT` ledger entries, marks job `COMMITTED`, and writes a single summary `audit_logs` record.

### 4.4 Background Worker (Alerts & Daily Digest)

The `worker` container runs two lightweight asyncio loops against PostgreSQL:
1. **Outbox Poller (every 10s):** Claims `PENDING` rows in `email_outbox` using `SELECT ... FOR UPDATE SKIP LOCKED`, sends emails via Resend/SMTP, marks `SENT` or applies exponential backoff (up to 5 retries).
2. **Digest Scheduler (every 60s):** Checks `alert_configs`: if `daily_digest_enabled` and current UTC hour >= `digest_hour_utc` and `last_digest_sent_at` is before today (UTC), compiles all active Out-of-Stock & Low-Stock `(SKU, location)` rows and enqueues a `DAILY_DIGEST` email in `email_outbox`.

---

## 5. Authentication, Security & RBAC

- **Password Hashing:** `argon2-cffi` (Argon2id, OWASP-recommended parameters).
- **Session Tokens:**
  - Short-lived JWT access token (15 min, HS256/EdDSA) sent via `Authorization: Bearer` or `HttpOnly` cookie.
  - Rotating refresh token (7 days) stored in an `HttpOnly`, `Secure`, `SameSite=Lax` cookie; SHA-256 hash stored in `refresh_tokens` for instant revocation on logout, password reset, or user deactivation.
  - Refresh endpoint requires a custom header (`X-Requested-With: IMS`) to defend against CSRF.
- **Brute-Force Protection:** Per-IP sliding-window rate limit (10 login attempts / min) + per-account lockout (`failed_login_attempts >= 5` locks account for 15 minutes, logged in `audit_logs`).
- **RBAC Enforcement:** Every FastAPI router uses `Depends(require_roles("ADMIN", "MANAGER"))` (etc.) directly on the endpoint—never relying solely on frontend hiding.
- **Audit Helper:** `AuditService.log(db, actor, action, entity_type, entity_id, before, after, metadata)` runs inside the same DB session transaction as the mutation so state changes and audit trails cannot diverge.

---

## 6. Frontend Architecture & Keyboard-Wedge Scan UX

- **Responsive Shell:** Left sidebar on desktop (`>=1280px`), collapsible drawer + bottom quick-action bar on mobile (`>=375px`).
- **Reusable `QuickScanBar` Component & `useBarcodeScanner` Hook:**
  - Always-focusable scan input present on **Catalog Lookup**, **Receive PO**, **Manual Stock-Out**, **Adjustments**, and **Transfers**.
  - Detects keyboard-wedge input ending in `Enter` (works with USB and Bluetooth HID scanners without camera/WebRTC).
  - Calls `GET /api/v1/catalog/scan?code=<barcode_or_sku>` (indexed exact-match query, `<50ms` DB time, `<300ms` p95 end-to-end).
  - **Cart Behavior:** If scanned variant already exists in the active receive/deduct/transfer list, increments line qty by `+1`, highlights the row briefly, and plays a short Web Audio API confirmation tone; unrecognized or archived barcodes play an error buzz and show a non-blocking banner without losing focus on the scan input.
- **Data Fetching & Caching:** TanStack Query with typed `openapi-fetch` client; mutations invalidate affected balance/PO/dashboard queries immediately; `Idempotency-Key` UUID attached per user submit action.

---

## 7. API Design Conventions

- **Base Path:** `/api/v1`
- **Pagination & Filtering:** Standard query params `page`, `page_size` (default 50, max 200), `sort_by`, `sort_dir`, plus resource-specific filters; returns `{ items, total, page, page_size }`.
- **Error Envelope:**
  ```json
  { "code": "NEGATIVE_STOCK_BLOCKED", "message": "Insufficient stock at Main Warehouse (on hand: 2, requested: -5).", "details": { "on_hand_qty": 2, "requested_delta": -5 } }
  ```
- **CSV Export:** All export endpoints stream `text/csv; charset=utf-8` via FastAPI `StreamingResponse` using the exact same query filter builder as the UI table endpoints so exports always match active UI filters.

---

## 8. Requirement Traceability Matrix (PRD → Screen → API → Data)

Every functional and key operational requirement from [PRD.md](./PRD.md) is mapped below to its UI screen(s), API endpoint(s), and PostgreSQL table(s)/column(s).

| PRD Ref | Requirement | Screen / Route (Next.js) | API Endpoint(s) (FastAPI) | Data Model (Tables & Key Columns) |
| :--- | :--- | :--- | :--- | :--- |
| **§4.7 / §2.2** | Email/password login, refresh, logout, lockout & rate limit | `/login` | `POST /api/v1/auth/login`, `POST /api/v1/auth/refresh`, `POST /api/v1/auth/logout`, `GET /api/v1/auth/me` | `users` (`email`, `password_hash`, `role`, `is_active`, `failed_login_attempts`, `locked_until`), `refresh_tokens` |
| **§4.7** | Password reset flow | `/forgot-password`, `/reset-password` | `POST /api/v1/auth/forgot-password`, `POST /api/v1/auth/reset-password` | `password_reset_tokens`, `users` (`password_hash`), `email_outbox`, `refresh_tokens` (revoke all) |
| **§2.2** | Admin user & role management (`ADMIN`/`MANAGER`/`STAFF`) | `/settings/users` | `GET /api/v1/users`, `POST /api/v1/users`, `PATCH /api/v1/users/{id}`, `POST /api/v1/users/{id}/deactivate` | `users`, `refresh_tokens`, `audit_logs` |
| **§2.2 / §3.3** | Global org settings (base currency, org name) | `/settings/organization` | `GET /api/v1/settings/organization`, `PATCH /api/v1/settings/organization` | `org_settings` (`org_name`, `base_currency`), `audit_logs` |
| **§4.2** | Locations CRUD (max 3 active) & deactivation guard (zero stock + no open POs) | `/settings/locations` | `GET /api/v1/locations`, `POST /api/v1/locations`, `PATCH /api/v1/locations/{id}`, `POST /api/v1/locations/{id}/deactivate` | `locations`, `inventory_balances` (check `on_hand_qty = 0`), `purchase_orders` (check no `ORDERED`/`PARTIALLY_RECEIVED`), `audit_logs` |
| **§4.1** | Parent Product & SKU Variant CRUD (unique SKU/barcode, default variant, archive) | `/catalog`, `/catalog/new`, `/catalog/[productId]` | `GET /api/v1/products`, `POST /api/v1/products`, `GET/PATCH /api/v1/products/{id}`, `POST/PATCH /api/v1/products/{id}/variants`, `POST /api/v1/variants/{id}/archive` | `products`, `product_variants` (`sku`, `barcode`, `attributes_json`, `is_default`, `unit_cost`, `status`), `audit_logs` |
| **§4.1** | Per-location replenishment settings (`reorder_point`, `target_stock_level`) | `/catalog/[productId]` (Replenishment tab) | `PUT /api/v1/variants/{variantId}/balances/{locationId}/replenishment` | `inventory_balances` (`reorder_point`, `target_stock_level`), `audit_logs` |
| **§4.1 / §4.6** | Fast catalog search & barcode/SKU lookup (`<300ms`) | `/catalog` (Search + `QuickScanBar`), Global Header Quick Lookup | `GET /api/v1/catalog/search?q=`, `GET /api/v1/catalog/scan?code=` | `products` (`name` trigram), `product_variants` (`sku`, `barcode`), `inventory_balances` (`on_hand_qty`) |
| **§4.3** | Ad-hoc Stock-In (`RECEIVE`) + Moving Weighted Average (MWA) cost update | `/movements/receive` | `POST /api/v1/movements/receive` | `product_variants` (`unit_cost` locked), `inventory_balances` (`on_hand_qty` locked), `stock_movements` (`RECEIVE`, `unit_cost_snapshot`), `audit_logs`, `idempotency_keys` |
| **§4.3** | Manual Stock-Out (`DEDUCT`) + negative-stock block & Manager/Admin override | `/movements/deduct` | `POST /api/v1/movements/deduct` | `inventory_balances` (locked), `stock_movements` (`DEDUCT`, `is_negative_override`, `override_reason`, `reference_id`), `email_outbox`, `audit_logs`, `idempotency_keys` |
| **§4.3** | Reason-coded Manual Adjustment (`ADJUST`, Manager/Admin only) | `/movements/adjust` | `POST /api/v1/movements/adjust` | `inventory_balances` (locked), `stock_movements` (`ADJUST`, `reason_code`, `notes`, `is_negative_override`, `override_reason`), `email_outbox`, `audit_logs` |
| **§4.3** | Atomic Inter-Location Transfer (`TRANSFER_OUT` + `TRANSFER_IN`) | `/movements/transfer` | `POST /api/v1/movements/transfer` | `inventory_balances` (both locations locked in deterministic UUID order), `stock_movements` (paired rows with shared `transfer_group_id`), `email_outbox`, `audit_logs` |
| **§4.4** | Supplier directory CRUD (active/archived, lead time) | `/suppliers`, `/suppliers/[id]` | `GET/POST /api/v1/suppliers`, `GET/PATCH /api/v1/suppliers/{id}`, `POST /api/v1/suppliers/{id}/archive` | `suppliers` (`name`, `contact_name`, `email`, `phone`, `address`, `lead_time_days`, `is_active`), `audit_logs` |
| **§4.4** | Purchase Order lifecycle (`DRAFT` → `ORDERED` → `CANCELLED` / close-short) | `/purchase-orders`, `/purchase-orders/new`, `/purchase-orders/[id]` | `GET/POST /api/v1/purchase-orders`, `GET/PATCH /api/v1/purchase-orders/{id}`, `POST /api/v1/purchase-orders/{id}/submit`, `POST /api/v1/purchase-orders/{id}/cancel`, `POST /api/v1/purchase-orders/{id}/close-short` | `purchase_orders`, `purchase_order_items`, `audit_logs` |
| **§4.4 / §4.6** | Receive inventory against open PO (full/partial, barcode scan, over-receive guard, MWA update) | `/purchase-orders/[id]/receive` | `POST /api/v1/purchase-orders/{id}/receive` | `purchase_orders` (`status`), `purchase_order_items` (`received_qty`), `product_variants` (`unit_cost`), `inventory_balances` (`on_hand_qty`, `low_stock_alerted_at`), `stock_movements` (`RECEIVE`, `reference_type='PO'`), `audit_logs`, `idempotency_keys` |
| **§4.5** | Low-Stock Dashboard (severity sort, On Order, Suggested Reorder Qty) & One-Click Draft PO | `/` (Dashboard) & `/alerts/low-stock` | `GET /api/v1/alerts/low-stock`, `POST /api/v1/alerts/low-stock/create-draft-pos` | `inventory_balances`, `product_variants`, `products`, `suppliers`, `purchase_orders`, `purchase_order_items` (live `on_order_qty` + new `DRAFT` POs), `audit_logs` |
| **§4.5** | Email alert config (immediate + daily digest) & deduplication | `/settings/alerts` | `GET /api/v1/settings/alerts`, `PATCH /api/v1/settings/alerts`, `POST /api/v1/settings/alerts/test` | `alert_configs`, `inventory_balances` (`low_stock_alerted_at`), `email_outbox`, `audit_logs` |
| **§4.6** | Keyboard-wedge barcode scanning (`+1` increment, audio/visual feedback) | Embedded `QuickScanBar` on `/catalog`, `/purchase-orders/[id]/receive`, `/movements/deduct`, `/movements/adjust`, `/movements/transfer` | `GET /api/v1/catalog/scan?code=` | `product_variants` (`barcode`, `sku`, `status`), `products` (`name`), `inventory_balances` |
| **§4.6** | CSV Import: Catalog & Initial Stock (dry-run preview + atomic commit) | `/imports/catalog` | `POST /api/v1/imports/catalog/preview`, `POST /api/v1/imports/{jobId}/commit`, `GET /api/v1/imports/templates/catalog.csv` | `csv_import_jobs`, `products`, `product_variants`, `inventory_balances`, `stock_movements` (`RECEIVE`, `reference_type='CSV'`), `audit_logs` |
| **§4.6** | CSV Import: Bulk Stock-Out / Sales Deductions (dry-run preview + atomic commit) | `/imports/stock-out` | `POST /api/v1/imports/stock-out/preview`, `POST /api/v1/imports/{jobId}/commit`, `GET /api/v1/imports/templates/stock-out.csv` | `csv_import_jobs`, `inventory_balances` (locked), `stock_movements` (`DEDUCT`, `reference_type='CSV'`), `email_outbox`, `audit_logs` |
| **§4.6** | Catalog CSV Export (respecting active filters) | `/catalog` ("Export CSV" button) | `GET /api/v1/catalog/export.csv` | `products`, `product_variants`, `inventory_balances`, `suppliers` |
| **§4.7** | Report 1: Stock on Hand (UI + CSV; Staff-accessible) | `/reports/stock-on-hand` | `GET /api/v1/reports/stock-on-hand`, `GET /api/v1/reports/stock-on-hand.csv` | `inventory_balances`, `product_variants`, `products`, `locations`, `suppliers`, `purchase_orders`, `purchase_order_items` |
| **§4.7** | Report 2: Low Stock & Reorder (UI + CSV; Manager/Admin) | `/reports/low-stock` | `GET /api/v1/reports/low-stock`, `GET /api/v1/reports/low-stock.csv` | `inventory_balances`, `product_variants`, `products`, `locations`, `suppliers`, `purchase_orders`, `purchase_order_items` |
| **§4.7** | Report 3: Inventory Valuation by Location / Category / SKU (UI + CSV; Manager/Admin) | `/reports/valuation` | `GET /api/v1/reports/valuation`, `GET /api/v1/reports/valuation.csv` | `inventory_balances` (`on_hand_qty`), `product_variants` (`unit_cost`), `products` (`category`), `locations` |
| **§4.7** | Report 4: Movement History (UI + CSV; filters incl. negative override; Manager/Admin) | `/reports/movements` | `GET /api/v1/reports/movements`, `GET /api/v1/reports/movements.csv` | `stock_movements`, `product_variants`, `products`, `locations`, `users` |
| **§4.7** | Immutable Audit Log viewer (before/after JSON diff; Manager/Admin) | `/audit-logs` | `GET /api/v1/audit-logs`, `GET /api/v1/audit-logs/{id}` | `audit_logs`, `users` |
| **§6.2** | Health checks & readiness probes | N/A (ops / Docker healthcheck) | `GET /api/v1/health/live`, `GET /api/v1/health/ready` | PostgreSQL `SELECT 1` + worker heartbeat check |

---

## 9. Deployment, Operations & v1.1 Extensibility

### 9.1 Docker Compose Deployment
- **Services:** `caddy` (80/443), `frontend` (3000, internal), `backend` (8000, internal, 2–4 Uvicorn workers), `worker` (background alert/digest loop), `postgres` (PostgreSQL 16 with persistent volume).
- **Migrations:** Executed automatically on deploy as a one-shot release command (`alembic upgrade head`) before `backend` and `worker` start.
- **Backups:** Daily cron executes `pg_dump --format=custom`, encrypts with `age` or `gpg`, and uploads to off-host S3/Backblaze B2 with 30-day retention. Monthly automated restore test verifies RPO <= 24h and RTO <= 30m.

### 9.2 Performance Verification Plan (PRD §6.2)
- Seed a benchmark dataset of **10,000 SKU variants**, **3 locations**, and **500,000 `stock_movements` rows**.
- Verify via `locust`/`k6` with 20 concurrent users:
  - `/api/v1/catalog/scan` & single movement commit `<300ms` p95.
  - Paginated reports & ledger queries `<2s` p95.
  - 1,000-row CSV preview + commit `<10s`.
- Automated pytest concurrency suite firing 20 parallel deductions against the same `(variant_id, location_id)` to verify `SELECT ... FOR UPDATE` prevents race conditions and enforces negative-stock blocking.

### 9.3 v1.1 Readiness (No Re-Architecture Required)
- **Stocktakes / Cycle Counts (v1.1):** Adding `stocktake_sessions` and `stocktake_lines` will post approved variances directly through `LedgerService.record_movement(ADJUST, reference_type='STOCKTAKE')` without changing `inventory_balances` or `stock_movements`.
- **Mobile Camera Barcode Scanning (v1.1):** `QuickScanBar` accepts any decoded barcode string, so a future WebRTC/ZXing camera modal simply feeds decoded strings into the existing `onScan(code)` callback.
