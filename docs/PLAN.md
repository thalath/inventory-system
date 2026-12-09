# Implementation Plan: Inventory Management System (IMS) — Lean v1

| Field | Value |
| :--- | :--- |
| **Product** | Inventory Management System (IMS) — Lean v1 |
| **Source Docs** | [PRD.md](./PRD.md) · [DESIGN.md](./DESIGN.md) |
| **Stack** | FastAPI (Python 3.12) + Next.js (TypeScript) + PostgreSQL 16 (Docker Compose + Caddy) |
| **Target Timeline** | 8–9 Weeks Delivery + 1 Week Buffer (within 6–10 Week MVP) |
| **Execution Style** | Vertical Slices — **UI + API + DB** shipped, tested, and demoed in every milestone |
| **Last Updated** | 2026-12-09 |

---

## 1. Sequencing Strategy (Risk-First Vertical Slices)

Rather than building horizontal layers (all DB tables, then all APIs, then all UI) or leaving concurrency and bulk imports until late in the schedule, milestones are ordered to burn down the highest technical and data-integrity risks immediately after the walking skeleton:

| Risk (from PRD §8 & DESIGN §4) | Addressed In | Why Early? |
| :--- | :---: | :--- |
| **Ledger race conditions, transfer deadlocks, MWA rounding drift, & negative-stock policy** | **M1** | Every downstream flow (PO receiving, CSV imports, alerts, valuation) calls `LedgerService`. Proving `SELECT ... FOR UPDATE`, append-only triggers, and `Decimal` MWA math first prevents costly rewrites. |
| **Barcode lookup latency (`<300ms` at 10k SKUs) & keyboard-wedge floor UX** | **M2** | `QuickScanBar` is reused across Lookup, Receive PO, Deduct, Adjust, and Transfer; validating trigram/unique indexes and HID scanner ergonomics early locks in the floor UX. |
| **Malformed CSV imports corrupting live balances** | **M4** | Proving two-phase dry-run preview + all-or-nothing transactional commit early lets the team test real spreadsheet migrations weeks before launch. |
| **Email alert fatigue & duplicate cron fires** | **M5** | Validates the brokerless Postgres outbox + dedicated `worker` container and `low_stock_alerted_at` deduplication end-to-end. |

### Milestone Overview

```mermaid
flowchart LR
    M0["M0: Walking Skeleton\n(Wk 1)"] --> M1["M1: Riskiest Core\nLedger + MWA + Locks\n(Wk 2)"]
    M1 --> M2["M2: Catalog, Locations\n& Barcode Scan UX\n(Wk 3)"]
    M2 --> M3["M3: Suppliers &\nPO Receiving\n(Wk 4)"]
    M3 --> M4["M4: Two-Phase\nCSV Imports\n(Wk 5)"]
    M4 --> M5["M5: Low-Stock Alerts,\nDraft PO & Worker\n(Wk 6)"]
    M5 --> M6["M6: 4 Reports, Audit UI\n& Full Auth/Admin\n(Wk 7)"]
    M6 --> M7["M7: Load Test, Backups,\nMobile QA & Launch\n(Wks 8–9)"]
```

---

## 2. Milestones (Vertical Slices)

### M0: Walking Skeleton — Runs, One Test, CI, Deployed (Week 1)
Prove the entire monorepo toolchain, Python↔TypeScript OpenAPI contract generation, Docker Compose packaging, CI pipeline, and HTTPS deployment before writing domain logic.

- **DB:** PostgreSQL 16 container; Alembic initialized with migration `0001_init` creating the `org_settings` singleton table (`id = 1`, `org_name`, `base_currency`).
- **API:** FastAPI app scaffold with Pydantic settings, SQLAlchemy 2.0 session factory, `GET /api/v1/health/live` and `GET /api/v1/health/ready` (executes `SELECT 1` + reads `org_settings`), and `openapi-typescript` codegen script exporting typed TS contracts to `frontend/src/lib/api/`.
- **UI:** Next.js 15 (App Router, TypeScript, Tailwind CSS, shadcn/ui) landing status page calling `/api/v1/health/ready` via the generated `openapi-fetch` client and rendering live API + DB status.
- **Test, CI & Deploy:**
  - **One vertical test:** `pytest` integration test spinning up Postgres, running `alembic upgrade head`, and asserting `GET /api/v1/health/ready` returns `200` with `db: "ok"`.
  - **CI (GitHub Actions):** Runs `ruff` + `mypy` + `pytest` (backend), `eslint` + `tsc` + OpenAPI schema-drift check (frontend), and builds Docker images on every PR.
  - **Deployed:** `docker-compose.yml` (`caddy`, `frontend`, `backend`, `postgres`) deployed to staging VPS/PaaS over HTTPS with automatic `alembic upgrade head` release step.
- **Demo:** Open the live HTTPS staging URL in a browser to see the Next.js page report live FastAPI + PostgreSQL health, show a green GitHub Actions run executing the backend DB test and OpenAPI type-sync check, and verify a local `docker compose up` matches staging.

---

### M1: Riskiest Flow First — Immutable Stock Ledger, Row Locks, MWA Costing & Negative-Stock Policy (Week 2)
Build and stress-test the transactional heart of the system end-to-end so concurrency, cost accuracy, and ledger immutability are guaranteed from day one.

- **DB:** Migrations for `users`, `refresh_tokens`, `locations`, `products`, `product_variants`, `inventory_balances`, `stock_movements`, `audit_logs`, and `idempotency_keys`; PostgreSQL `prevent_ledger_mutation()` `BEFORE UPDATE OR DELETE` triggers on `stock_movements` and `audit_logs`; check constraints (`quantity_delta <> 0`, `unit_cost >= 0`, override reason required); seed script with 3 test roles (`ADMIN`, `MANAGER`, `STAFF`), 2 locations, and sample SKU variants.
- **API:**
  - Auth & RBAC foundation: `POST /api/v1/auth/login` (Argon2id), `/refresh` (rotating HTTP-only cookie + `X-Requested-With` CSRF guard), `/logout`, `/me`, and `Depends(require_roles(...))`.
  - `LedgerService.record_movement()` + `AuditService.log()` inside a single ACID transaction:
    - `POST /api/v1/movements/receive`: locks `product_variants` + all variant `inventory_balances` (`FOR UPDATE`), computes Moving Weighted Average (MWA) cost in Python `Decimal` (`NUMERIC(12,4)`), appends `RECEIVE` row.
    - `POST /api/v1/movements/deduct`: locks target balance (`FOR UPDATE`), blocks negative stock (`409 NEGATIVE_STOCK_BLOCKED`), allows Manager/Admin override with mandatory `override_reason` (`is_negative_override = true`), rejects Staff override (`403`).
    - `POST /api/v1/movements/adjust`: Manager/Admin only, mandatory `reason_code` + note.
    - `POST /api/v1/movements/transfer`: locks `[source_location_id, dest_location_id]` in deterministic UUID order to prevent AB-BA deadlocks, writes paired `TRANSFER_OUT` / `TRANSFER_IN` rows sharing `transfer_group_id`.
  - **Verification Tests:** 20-concurrent-worker `pytest` firing simultaneous deductions and cross-location transfers against Postgres (asserting zero balance drift, zero deadlocks, and exact negative-stock blocking), plus tests asserting SQL `UPDATE`/`DELETE` on `stock_movements` raises a DB error.
- **UI:** `/login`, responsive shell (sidebar + mobile nav), and functional `/movements/receive`, `/movements/deduct`, `/movements/adjust`, and `/movements/transfer` screens with live balance/MWA preview, `Idempotency-Key` headers, and the Manager negative-stock override modal.
- **Demo:** Log in as Staff and get blocked trying to deduct below zero; log in as Manager to receive 10 units at `$10.00` then 10 units at `$14.00` (watching MWA update to `$12.00`), transfer 5 units atomically between Warehouse and Storefront, execute a reason-coded adjustment and a negative-stock override, and run the 20-thread concurrency test live showing zero race conditions and DB rejection of ledger edits.

---

### M2: Product/SKU Catalog, Locations & Keyboard-Wedge Barcode Scanning (Week 3)
De-risk fast catalog search (`<300ms` at 10k SKUs) and build the reusable keyboard-wedge scan UX that powers daily floor workflows.

- **DB:** Enable `pg_trgm`; add `GIN` trigram indexes on `products.name` and `product_variants.sku`, case-insensitive `UNIQUE (LOWER(sku))`, partial `UNIQUE (barcode) WHERE barcode IS NOT NULL`; enforce max 3 active locations constraint; add 10,000-SKU benchmark seed script.
- **API:**
  - Products & Variants CRUD (`GET/POST /api/v1/products`, `GET/PATCH /products/{id}`, `POST/PATCH /products/{id}/variants`, `POST /variants/{id}/archive`), auto-creating 1 default variant for simple products and rejecting archived SKUs in movements.
  - Per-location replenishment thresholds (`PUT /api/v1/variants/{variantId}/balances/{locationId}/replenishment`).
  - Fast lookup endpoints: `GET /api/v1/catalog/search?q=` and `GET /api/v1/catalog/scan?code=` verified `<300ms` p95 on 10k seeded SKUs.
  - Locations CRUD (`GET/POST/PATCH /api/v1/locations`, `POST /locations/{id}/deactivate` blocking deactivation when `on_hand_qty != 0`).
  - Filtered Catalog CSV export (`GET /api/v1/catalog/export.csv`).
- **UI:**
  - `/catalog`, `/catalog/new`, `/catalog/[productId]` (variant matrix, archive toggle, per-location `reorder_point`/`target_stock_level` tab, filtered "Export CSV" button).
  - `/settings/locations` (Admin-only create/rename/deactivate with non-zero stock block messaging).
  - Reusable `QuickScanBar` component + `useBarcodeScanner` hook (barcode + `Enter` lookup, `+1` qty increment on repeat scans, Web Audio confirmation/error beep) embedded into Catalog Lookup and M1 movement screens (`/movements/deduct`, `/adjust`, `/transfer`).
- **Demo:** Create a multi-variant T-Shirt product (Size/Color) with unique SKUs and barcodes, set per-location reorder points, scan a barcode three times in a row on `/movements/deduct` (watching qty increment `1 → 2 → 3` with beep feedback and `<300ms` lookup on a 10k-SKU dataset), verify duplicate SKU rejection and location deactivation guard, and download a filtered Catalog CSV.

---

### M3: Suppliers & Purchase Order Lifecycle with Partial Receiving (Week 4)
Connect replenishment purchasing directly to `LedgerService` and MWA cost recalculation, with keyboard-wedge barcode receiving.

- **DB:** Migrations for `suppliers`, `purchase_orders`, `purchase_order_items`, and `v_on_order_by_variant_location` SQL view; extend location deactivation guard to reject deactivation if open POs (`ORDERED` / `PARTIALLY_RECEIVED`) target that location.
- **API:**
  - Suppliers CRUD + archive (`GET/POST /api/v1/suppliers`, `GET/PATCH /suppliers/{id}`, `POST /suppliers/{id}/archive`).
  - PO CRUD & state machine (`GET/POST /api/v1/purchase-orders`, `GET/PATCH /{id}`, `POST /{id}/submit`, `POST /{id}/cancel` when zero received, `POST /{id}/close-short` for Manager/Admin).
  - `POST /api/v1/purchase-orders/{id}/receive`: locks PO (`FOR UPDATE`), checks over-receiving (`409` warning; `403` if Staff attempts confirmation; allowed with Manager/Admin `confirm_over_receive=true`), records `RECEIVE` ledger movements via `LedgerService` (recalculating MWA cost), increments `received_qty`, and auto-transitions PO status (`PARTIALLY_RECEIVED` / `RECEIVED`).
- **UI:** `/suppliers`, `/suppliers/[id]`, `/purchase-orders`, `/purchase-orders/new`, `/purchase-orders/[id]` (status badge, Submit/Cancel/Close-Short actions), and `/purchase-orders/[id]/receive` powered by `QuickScanBar` for scan-to-receive line entry and over-receive confirmation modal.
- **Demo:** Create a supplier and a Draft PO for 20 units at `$15.00`, submit it to `ORDERED` (verifying `on_order_qty = 20`), log in as Staff to scan-receive 12 units (PO auto-transitions to `PARTIALLY_RECEIVED`, balance +12, MWA updated, `on_order_qty = 8`), confirm Staff is blocked from over-receiving, and have Manager close-short or complete receipt to `RECEIVED`.

---

### M4: Riskiest Bulk Flow — Two-Phase CSV Imports (Catalog & Stock-Out) (Week 5)
Eliminate spreadsheet-migration and bulk-deduction corruption risk via mandatory dry-run previews and atomic commits.

- **DB:** Migration for `csv_import_jobs` (`PREVIEWED`, `COMMITTED`, `EXPIRED`, `FAILED`, JSON preview payload + row errors); deterministic batch locking sorted by `(variant_id, location_id)` on stock-out commit.
- **API:**
  - `GET /api/v1/imports/templates/catalog.csv` and `/stock-out.csv`.
  - `POST /api/v1/imports/catalog/preview` & `POST /api/v1/imports/stock-out/preview`: streams CSV, validates schemas, detects unknown SKUs, duplicates, invalid numbers, and cumulative negative-stock violations across rows in the same file.
  - `POST /api/v1/imports/{jobId}/commit`: rejects if `error_rows > 0` under default all-or-nothing mode; re-validates inside one ACID transaction, creates/updates catalog + optional initial-stock `RECEIVE` rows or bulk `DEDUCT` ledger entries, and logs a summary `audit_logs` entry.
  - **Performance Test:** Automated pytest importing 1,000 rows in `<10s`.
- **UI:** `/imports/catalog` and `/imports/stock-out` with downloadable templates, file upload, dry-run summary banner + filterable row-level error table, and atomic Commit action (disabled when errors exist in all-or-nothing mode).
- **Demo:** Upload a bulk stock-out CSV containing one bad row (unknown SKU or negative-stock breach) to verify dry-run preview highlights the exact row error and blocks commit with zero DB changes; fix the row, re-upload, commit atomically, and verify all balances, ledger entries, and audit log update in `<10s` for a 1,000-row file.

---

### M5: Stockout Prevention, Low-Stock Dashboard & Email Alert Worker (Week 6)
Deliver automated stockout visibility, overstock-aware suggested reorder quantities, one-click Draft PO generation, and brokerless email alerts.

- **DB:** Migrations for `alert_configs`, `email_outbox`, and partial index on `inventory_balances (reorder_point > 0 AND on_hand_qty <= reorder_point)`; wire `low_stock_alerted_at` deduplication & `email_outbox` enqueueing directly inside `LedgerService.record_movement()`.
- **API & Worker:**
  - `GET /api/v1/alerts/low-stock`: severity-sorted (`Out of Stock` first, then `Low Stock`), returning `on_hand_qty`, live `on_order_qty`, `reorder_point`, `target_stock_level`, `suggested_reorder_qty = max(0, target - (on_hand + on_order))`, and missing-par warning.
  - `POST /api/v1/alerts/low-stock/create-draft-pos`: creates Draft PO(s) grouped by default supplier pre-filled with suggested quantities.
  - `GET/PATCH /api/v1/settings/alerts` & `POST /api/v1/settings/alerts/test`.
  - Dedicated `worker` Docker service (`app.worker`): polls `email_outbox` with `SELECT ... FOR UPDATE SKIP LOCKED`, delivers via Resend/SMTP (Mailpit in local dev/staging), runs daily digest cron, and updates worker heartbeat checked by `/api/v1/health/ready`.
- **UI:** `/` Dashboard (KPI cards, negative-override count, Low-Stock summary), `/alerts/low-stock` (severity badges, Suggested Reorder Qty, one-click **"Create Draft PO"**), and `/settings/alerts` (recipients, immediate/daily digest toggles, UTC digest hour, "Send Test Email").
- **Demo:** Deduct a SKU across its reorder point, watch an immediate alert email arrive in Mailpit/inbox once while a second deduction does **not** send a duplicate email, verify the SKU appears on `/alerts/low-stock` with `suggested_reorder_qty` accounting for open POs, click **"Create Draft PO"** to generate supplier-grouped draft POs, and trigger a daily digest email from the worker container.

---

### M6: Four Core Reports (+ CSV Export), Audit Log Viewer & Full Auth/Admin Hardening (Week 7)
Complete operational visibility, accountability, and full RBAC/admin self-service.

- **DB:** Migration for `password_reset_tokens`; composite reporting and audit indexes (`stock_movements(created_at DESC)`, `stock_movements(variant_id, location_id, created_at DESC)`, `audit_logs(entity_type, entity_id, created_at DESC)`); activate `failed_login_attempts` / `locked_until` enforcement on `users`.
- **API:**
  - 4 Core Reports (JSON + matching filtered streaming UTF-8 CSV):
    1. `GET /api/v1/reports/stock-on-hand` + `.csv` *(Admin, Manager, Staff)*
    2. `GET /api/v1/reports/low-stock` + `.csv` *(Admin, Manager)*
    3. `GET /api/v1/reports/valuation` + `.csv` (totals by Location, Category, SKU) *(Admin, Manager)*
    4. `GET /api/v1/reports/movements` + `.csv` (date, location, SKU/barcode, type, user, `is_negative_override`) *(Admin, Manager)*
  - `GET /api/v1/audit-logs` & `/{id}` *(Admin, Manager)*.
  - Admin User/Role management (`/api/v1/users` CRUD + deactivate revoking all refresh tokens) & Org Settings (`/api/v1/settings/organization`).
  - Password reset flow (`POST /api/v1/auth/forgot-password`, `/reset-password` via `email_outbox`) + per-IP login rate limit and 5-attempt account lockout (15 min) logged to `audit_logs`.
- **UI:** `/reports/stock-on-hand`, `/reports/low-stock`, `/reports/valuation` (KPI cards + grouped tabs), `/reports/movements`, `/audit-logs` (filter bar + before/after JSON diff drawer), `/settings/users`, `/settings/organization`, `/forgot-password`, `/reset-password`.
- **Demo:** Log in as Staff and verify access to Stock on Hand + CSV export while Valuation, Movements, and Audit Logs return `403` and are hidden; switch to Admin to export all 4 filtered CSV reports, inspect a before/after JSON diff for a negative-stock override in `/audit-logs`, trigger a 5-failure account lockout, create a new user, and complete a password reset via email link.

---

### M7: Scale Verification, Encrypted Backups, Mobile QA & Production Launch (Weeks 8–9)
Validate non-functional SLA targets at full PRD scale, test disaster recovery, and execute real-world spreadsheet migration before go-live.

- **DB:** Seed full-scale benchmark dataset (**10,000 SKU variants**, **3 locations**, **500,000 `stock_movements`**); run `EXPLAIN ANALYZE` on catalog search and all 4 reports to tune any slow plans; deploy automated daily encrypted `pg_dump` script (`infra/scripts/backup_pg.sh`) and execute a clean restore drill into a fresh Postgres instance.
- **API:** Run `k6`/`locust` load suite simulating **20 concurrent users** verifying PRD §6.2 targets (`<300ms` p95 barcode scan & movement commit, `<2s` p95 reports/tables, `<10s` 1,000-row CSV import); complete security checklist (HTTPS/TLS via Caddy, strict CORS, cookie flags, dependency CVE scan).
- **UI:** Mobile browser QA (`375px` viewport) across Lookup, PO Receive, Deduct, Adjust, and Transfer with an actual USB/Bluetooth keyboard-wedge scanner; UAT dry-run importing the organization's real legacy inventory spreadsheet via `/imports/catalog` and reconciling valuation totals to the cent.
- **Demo:** Present the `k6` latency report passing all PRD §6.2 p95 thresholds on 10k SKUs / 500k ledger rows, restore a live encrypted backup cleanly into a verification DB, scan and receive stock on a `375px` mobile browser in production, and sign off on the reconciled legacy spreadsheet migration.

---

## 3. Definition of Done (Every Milestone)

A milestone is only complete when:
1. **Vertical slice works end-to-end** (DB migration applies cleanly up/down, API passes pytest, UI uses regenerated OpenAPI TypeScript types).
2. **RBAC & Audit covered** (endpoint tests verify allowed vs. `403` roles; state mutations emit `audit_logs` in the same transaction).
3. **CI is green & staging is deployed** so the milestone **Demo** runs on the live deployed environment, not only `localhost`.
