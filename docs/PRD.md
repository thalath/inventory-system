# Product Requirements Document (PRD): Inventory Management System

| Field | Value |
| :--- | :--- |
| **Product** | Inventory Management System (IMS) — Lean v1 |
| **Status** | Draft — Ready for Engineering Review |
| **Target Timeline** | 6–10 Weeks (MVP) |
| **Target Architecture** | FastAPI (Python) + React/Next.js + PostgreSQL (Dockerized) |
| **Deployment Model** | Single-Organization (Single-Tenant) |
| **Last Updated** | 2026-12-09 |

---

## 1. Problem Statement & Objectives

### 1.1 The Problem
Small-to-medium retail and e-commerce teams (1–20 staff across 1–3 locations) currently rely on manual spreadsheets to track inventory. Spreadsheets break down quickly under daily operations, leading to:
- **Stockouts** on fast-moving SKUs because teams discover low stock too late.
- **Overstocking** because purchasing decisions ignore current on-hand and incoming Purchase Order (PO) quantities across locations.
- **No accountability or audit trail** when stock counts drift due to undocumented adjustments, transfers, or fulfillment errors.
- **High manual overhead** spent reconciling counts across sheets every week.

### 1.2 Product Vision
Provide a fast, reliable, responsive web-based Inventory Management System backed by an immutable stock ledger. Staff can scan items and log inventory movements from desktop or mobile browsers, Managers can control replenishment with POs and per-location reorder alerts, and leadership gets accurate real-time stock and valuation visibility without enterprise ERP complexity.

### 1.3 Success Metrics (90 Days Post-Launch)
| Metric | Target | Measurement Method |
| :--- | :--- | :--- |
| **Stockout Reduction** | **≥50% fewer** stockout incidents | Compare monthly zero-stock events on active SKUs vs. pre-launch baseline |
| **Inventory Count Accuracy** | **≥98%** physical-to-system accuracy | Spot checks comparing physical counts against system Stock on Hand |
| **Reconciliation Efficiency** | **≥60% less time** spent on weekly stock reconciliation | Team time-tracking comparison pre- vs. post-launch |

---

## 2. Target Users, Personas & Access Control

### 2.1 User Profile & Operating Environment
- **Organization Size:** 1–20 staff operating across 1–3 physical locations (e.g., storefront, backroom, warehouse).
- **Devices:** Responsive web application used on office desktops/laptops and mobile browsers on the floor.
- **Hardware:** Standard USB or Bluetooth keyboard-wedge barcode scanners (emulating keyboard input + `Enter`).

### 2.2 Roles & Permissions Matrix (RBAC)

| Capability | Admin | Manager | Staff |
| :--- | :---: | :---: | :---: |
| Manage users, roles, locations & global settings | Yes | No | No |
| Create/edit/archive products, SKU variants & reorder points | Yes | Yes | View only |
| Log Stock-In (receive), Stock-Out (deduct), & Inter-location Transfers | Yes | Yes | Yes |
| Log Manual Adjustments (with reason code) | Yes | Yes | No |
| Override negative-stock block (with mandatory reason) | Yes | Yes | No |
| Manage Suppliers & create/approve/cancel Purchase Orders | Yes | Yes | View POs |
| Receive inventory against open Purchase Orders | Yes | Yes | Yes |
| Import CSV (Catalog & Stock-Out deductions) | Yes | Yes | No |
| View Low-Stock Dashboard & configure email alerts | Yes | Yes | View only |
| View & export Reports (Valuation, Movement History, etc.) | Yes | Yes | Stock on Hand only |
| View immutable Audit Log | Yes | Yes | No |

---

## 3. Scope Definition

### 3.1 In Scope (Lean v1)
1. **Product & SKU Variant Catalog** (parent products + variants like Size/Color with unique SKU, barcode, cost, and per-location reorder thresholds).
2. **Multi-Location Tracking** (up to 3 locations with independent per-location stock balances and inter-location transfers).
3. **Immutable Stock Ledger** (receive, manual stock-out, reason-coded adjustments, transfers) with negative-stock protection (Manager/Admin override) and **Moving Weighted Average** cost valuation.
4. **Suppliers & Purchase Orders** (create, track, and receive full/partial POs).
5. **Stockout Prevention** (per-SKU, per-location reorder points, low-stock dashboard, email alerts, and suggested reorder quantities).
6. **USB/Bluetooth Barcode Scanning** (keyboard-wedge input across lookup and stock movement workflows) & **CSV Import/Export**.
7. **Authentication (Email/Password + RBAC), Immutable Audit Log, and 4 Core Reports** with CSV export.

### 3.2 Deferred to v1.1 (Explicitly Excluded from v1)
- **Stocktakes / Cycle Counts:** Dedicated physical count sheets, blind counts, and Manager variance-approval workflows.
- **Mobile Camera Barcode Scanning:** Browser-based camera decoding (WebRTC/ZXing). v1 relies on USB/Bluetooth keyboard-wedge scanners and manual SKU search.

### 3.3 Explicitly Out of Scope
- Accounting, general ledger integration, invoicing, and tax calculation.
- Live two-way POS or e-commerce storefront integrations (e.g., Shopify, WooCommerce, Square).
- Multi-currency support (single base currency configured at org level).
- AI/ML demand forecasting or automated PO auto-generation without human approval.
- Batch/lot numbers, expiration date (FEFO) tracking, and unit-level serialization.
- Multi-tenant SaaS architecture (v1 is single-organization).
- Offline-first / disconnected warehouse sync mode.

---

## 4. Functional Requirements (Lean v1)

### 4.1 Product & SKU Variant Catalog
- **Parent-Variant Hierarchy:**
  - A **Product** holds shared metadata: Name, Description, Category, Brand, Supplier (default optional), and Option Dimensions (e.g., `Size`, `Color`).
  - A **Product Variant (SKU)** is the trackable inventory unit with:
    - Unique `sku` code (case-insensitive unique constraint).
    - Unique `barcode` (EAN-13, UPC-A, Code128, or internal code; nullable if unbarcoded).
    - Variant option values (e.g., `Size: M, Color: Navy`). Simple products with no variants automatically have 1 default variant so all stock logic operates uniformly on `product_variant_id`.
    - `unit_cost` (current Moving Weighted Average cost, 4 decimal places internally, displayed to 2 decimals).
    - `status`: `ACTIVE` or `ARCHIVED` (archived SKUs cannot be used in new movements/POs but retain full historical ledger integrity).
- **Per-Location Replenishment Settings:**
  - Each `(variant_id, location_id)` stores:
    - `reorder_point` (integer `>= 0`): threshold at or below which the SKU triggers a low-stock alert.
    - `target_stock_level` (integer `>= reorder_point`): desired par level used to compute suggested reorder quantities and prevent overstocking.
- **Acceptance Criteria:**
  - Users can search the catalog by Product Name, SKU, or Barcode in `<300ms`.
  - Duplicate SKU codes or barcodes are rejected with clear validation messages.

### 4.2 Locations Management
- Admins can create, rename, and deactivate locations (supporting up to 3 active locations in v1).
- A location with non-zero on-hand stock or open incoming POs cannot be deactivated until stock is transferred/adjusted to zero and open POs are resolved.

### 4.3 Immutable Stock Ledger & Core Movements
All inventory changes MUST be recorded as append-only rows in `stock_movements`. Historical movement rows can never be edited or deleted; mistakes are corrected via a new offsetting movement.

#### Supported Movement Types
1. **`RECEIVE` (+qty):** Receiving stock from a Purchase Order or ad-hoc receipt into a location. Requires unit cost (defaults to PO line cost or current variant cost).
2. **`DEDUCT` (-qty):** Manual stock-out / sales fulfillment deduction from a location. Supports optional external reference (e.g., Order #).
3. **`ADJUST` (+/-qty):** Manager/Admin-only correction requiring a mandatory `reason_code` (`DAMAGED`, `LOST_SHRINKAGE`, `FOUND`, `DATA_CORRECTION`, `WRITE_OFF`) and free-text note.
4. **`TRANSFER_OUT` (-qty) & `TRANSFER_IN` (+qty):** Atomic inter-location transfer moving `qty` from `source_location_id` to `destination_location_id`, linked by a shared `transfer_group_id`. Both legs execute inside a single database transaction so stock is never lost mid-transfer.

#### Negative Stock Policy
- **Default Behavior:** Any movement that would bring `on_hand_qty < 0` at the target location MUST be rejected with an error showing current on-hand vs. requested quantity.
- **Manager/Admin Override:** Managers and Admins may submit an explicit override flag accompanied by a mandatory `override_reason`. Overridden movements are permanently flagged (`is_negative_override = true`) in both `stock_movements` and `audit_logs`.
- **Staff:** Cannot override negative stock under any circumstance.

#### Inventory Valuation: Moving Weighted Average (MWA) Cost
- Cost is tracked per SKU variant using Moving Weighted Average:
  - **On `RECEIVE` (positive quantity $Q_{\text{in}}$ at unit cost $C_{\text{in}}$):**
    - Let $Q_{\text{curr}} = \max(0, \text{total on-hand across all locations before receipt})$ and $C_{\text{curr}} = \text{current weighted average cost}$.
    - $$C_{\text{new}} = \frac{(Q_{\text{curr}} \times C_{\text{curr}}) + (Q_{\text{in}} \times C_{\text{in}})}{Q_{\text{curr}} + Q_{\text{in}}}$$
    - If $Q_{\text{curr}} \le 0$, $C_{\text{new}} = C_{\text{in}}$.
  - **On `DEDUCT`, `TRANSFER`, or `ADJUST`:**
    - Unit cost does **not** change; the movement snapshots the current `unit_cost` at transaction time for historical valuation accuracy.
- **Acceptance Criteria:**
  - Concurrent deductions against the same `(variant_id, location_id)` use row-level locking (`SELECT ... FOR UPDATE`) to guarantee accurate balances and enforce the negative-stock rule without race conditions.

### 4.4 Suppliers & Purchase Orders (POs)
- **Supplier Directory:** Name, contact person, email, phone, address, default lead time (days), notes, and active/archived status.
- **PO Lifecycle:**
  - `DRAFT` → Editable by Manager/Admin; does not count toward `on_order_qty`.
  - `ORDERED` → Submitted to supplier; counts toward `on_order_qty` for the destination location.
  - `PARTIALLY_RECEIVED` → Some line quantities received; remaining qty still counts toward `on_order_qty`.
  - `RECEIVED` → All line quantities received (or manually closed short by Manager/Admin).
  - `CANCELLED` → Allowed from `DRAFT` or `ORDERED` (if zero units received).
- **PO Line Items:** `variant_id`, `ordered_qty`, `received_qty`, `unit_cost`.
- **Receiving Against a PO:**
  - Staff, Managers, or Admins open an `ORDERED` or `PARTIALLY_RECEIVED` PO, scan barcodes or enter received quantities per line, and submit.
  - System validates `received_qty` (warns/requires Manager confirmation on over-receiving), creates `RECEIVE` ledger entries, updates `inventory_balances`, recalculates MWA cost, and transitions PO status automatically.

### 4.5 Stockout Prevention & Reorder Alerts
- **Low-Stock Trigger Condition:** For any active SKU at a location where `reorder_point > 0`:
  - **Out of Stock:** `on_hand_qty <= 0`
  - **Low Stock:** `0 < on_hand_qty <= reorder_point`
- **Suggested Reorder Quantity:**
  - Accounts for incoming open PO stock (`on_order_qty`) to prevent overstocking:
  - $$\text{suggested\_reorder\_qty} = \max\big(0,\; \text{target\_stock\_level} - (\text{on\_hand\_qty} + \text{on\_order\_qty})\big)$$
  - If `target_stock_level` is not set, displays deficit to reach `reorder_point` and flags missing par level.
- **Low-Stock Dashboard:**
  - Lists all Out-of-Stock and Low-Stock `(SKU, location)` rows sorted by severity (Out of Stock first), showing On Hand, On Order, Reorder Point, Suggested Reorder Qty, and Default Supplier.
  - One-click **"Create Draft PO"** pre-populates a draft PO grouped by supplier with suggested quantities.
- **Email Alerts:**
  - Admins/Managers configure alert recipients and cadence (immediate notification when a SKU crosses from Healthy → Low/Out-of-Stock, and/or daily digest summary).
  - Deduplication prevents repeated immediate emails for the same `(variant_id, location_id)` until stock recovers above `reorder_point`.

### 4.6 Barcode Scanning & CSV Import/Export
- **USB/Bluetooth Keyboard-Wedge Scanning:**
  - Quick-scan input bar available in Lookup, Receive PO, Manual Stock-Out, Adjustments, and Transfers.
  - Scanning a barcode followed by `Enter` resolves the SKU variant immediately; repeated scans of the same barcode increment the line quantity by `+1` with audio/visual confirmation (and clear error feedback on unrecognized barcodes).
- **CSV Import (Manager/Admin):**
  1. **Catalog & Initial Stock Import:** Create/update products, variants, barcodes, costs, and per-location reorder points (optional initial stock-in creates `RECEIVE` ledger entries).
  2. **Bulk Stock-Out / Sales Deduction Import:** Columns: `sku` (or `barcode`), `location_code`, `quantity`, `reference` (e.g., Order #), `date` (optional).
  - **Validation Flow:** Every import runs a dry-run preview showing valid rows vs. row-level errors (unknown SKU, negative stock violation, invalid quantity) before commit. All-or-nothing transaction option by default so partial bad files do not corrupt stock.
- **CSV Export:** One-click UTF-8 CSV download for the Catalog and all 4 core reports, respecting active UI filters.

### 4.7 Authentication, Audit Log & Core Reports
- **Authentication:**
  - Email + password login with Argon2id/bcrypt password hashing, account lockout/rate limiting on brute-force attempts, and password reset flow.
  - Stateless JWT (short-lived access token + HTTP-only refresh cookie) or secure server-side session tokens.
  - All API routes enforce RBAC server-side.
- **Immutable Audit Log:**
  - Captures user ID, timestamp (UTC), action type, target entity type & ID, before/after JSON diff, reason code, and override flag for: all stock movements, negative stock overrides, PO state changes, SKU/reorder-point edits, CSV imports, and user/role changes.
- **4 Core Reports (UI Table + CSV Export):**
  1. **Stock on Hand Report:** Filter by location, category, supplier, status (Healthy / Low / Out of Stock). Shows On Hand, On Order, Reorder Point, Target Level, Unit Cost, Total Value.
  2. **Low Stock & Reorder Report:** All SKUs at or below reorder point with Suggested Reorder Qty and Supplier lead time.
  3. **Inventory Valuation Report:** Total inventory value broken down by Location, Category, and SKU (`on_hand_qty × unit_cost`), plus summary KPI cards.
  4. **Movement History Report:** Filterable by date range, location, SKU/barcode, movement type, user, and negative-override flag.

---

## 5. High-Level Data Model (PostgreSQL)

| Table | Key Columns & Constraints |
| :--- | :--- |
| `users` | `id`, `email` (unique), `password_hash`, `full_name`, `role` (`ADMIN`/`MANAGER`/`STAFF`), `is_active`, `created_at` |
| `locations` | `id`, `code` (unique), `name`, `address`, `is_active`, `created_at` |
| `products` | `id`, `name`, `description`, `category`, `brand`, `default_supplier_id`, `status`, `created_at` |
| `product_variants` | `id`, `product_id` (FK), `sku` (unique), `barcode` (unique, nullable), `attributes_json` (e.g., `{"size":"M","color":"Blue"}`), `unit_cost` (`NUMERIC(12,4)`), `status` |
| `inventory_balances` | `id`, `variant_id` (FK), `location_id` (FK), `on_hand_qty` (`INTEGER`), `reorder_point`, `target_stock_level`, `low_stock_alerted_at`; `UNIQUE(variant_id, location_id)` |
| `stock_movements` | `id`, `variant_id`, `location_id`, `movement_type`, `quantity_delta` (signed int), `balance_after`, `unit_cost_snapshot`, `reason_code`, `reference_type` (`PO`/`MANUAL`/`CSV`/`TRANSFER`), `reference_id`, `transfer_group_id`, `is_negative_override`, `override_reason`, `created_by`, `created_at` (append-only) |
| `suppliers` | `id`, `name`, `contact_name`, `email`, `phone`, `lead_time_days`, `is_active` |
| `purchase_orders` | `id`, `po_number` (unique), `supplier_id`, `destination_location_id`, `status`, `expected_date`, `notes`, `created_by`, `created_at` |
| `purchase_order_items` | `id`, `purchase_order_id`, `variant_id`, `ordered_qty`, `received_qty`, `unit_cost` (`NUMERIC(12,4)`) |
| `audit_logs` | `id`, `actor_user_id`, `action`, `entity_type`, `entity_id`, `before_json`, `after_json`, `metadata_json`, `created_at` (append-only) |

---

## 6. Technical Architecture & Non-Functional Constraints

### 6.1 Stack & Deployment
- **Backend:** Python 3.11+ with **FastAPI**, SQLAlchemy 2.0 + Alembic migrations, Pydantic v2 validation.
- **Frontend:** **React / Next.js** (TypeScript) with responsive UI supporting desktop (`>=1280px`) and mobile (`>=375px`) viewports.
- **Database:** **PostgreSQL 16+** (single source of truth; transactional guarantees for ledger and balances).
- **Background Jobs / Email:** Lightweight worker or FastAPI background scheduler (e.g., APScheduler / Celery + SMTP/Resend/SES) for low-stock email alerts and daily digests.
- **Packaging:** Dockerized services (`backend`, `frontend`, `postgres`, optional reverse proxy) orchestrated via `docker-compose.yml` for reproducible single-org deployment.

### 6.2 Scale, Performance & Reliability Targets
- **Scale Envelope:** Up to **10,000 SKU variants**, **3 locations**, **20 concurrent users**, and **500,000+ ledger rows** per year without degradation.
- **Latency:**
  - Barcode/SKU lookup & single stock movement commit: `<300ms` p95.
  - Paginated catalog/ledger tables & core reports (up to 10k SKUs): `<2s` p95.
  - CSV import of 1,000 rows: `<10s`.
- **Integrity:** All stock updates run inside ACID transactions with row-level locking on `inventory_balances`. Database constraints prevent orphaned references and duplicate SKUs/barcodes.
- **Backups & Security:** Automated daily encrypted PostgreSQL backups with documented restore procedure; HTTPS/TLS enforced in deployment; strict CORS and CSRF/cookie protections.

---

## 7. Delivery Plan (6–10 Week MVP)

| Phase | Weeks | Deliverables |
| :--- | :---: | :--- |
| **Phase 1: Foundation & Catalog** | Weeks 1–2 | Dockerized FastAPI + Next.js + Postgres setup, Alembic schema, Email/Password Auth + RBAC, Locations, Product & SKU Variant CRUD, Catalog CSV import. |
| **Phase 2: Core Ledger & Costing** | Weeks 3–4 | Append-only `stock_movements` engine with row-level locking, Receive/Deduct/Adjust/Transfer flows, negative-stock block + Manager override, Moving Weighted Average costing, Bulk Stock-Out CSV import. |
| **Phase 3: Suppliers, POs & Scanning** | Weeks 5–6 | Supplier CRUD, PO lifecycle (`DRAFT` → `RECEIVED`), partial PO receiving tied to ledger & MWA cost, keyboard-wedge barcode scan UX across receiving/deduct/transfer. |
| **Phase 4: Alerts, Reports & Hardening** | Weeks 7–8 | Per-location reorder points, Low-Stock Dashboard + one-click Draft PO, email alerts/digest, 4 Core Reports + CSV export, Audit Log viewer. |
| **Phase 5: UAT, Migration & Launch** | Weeks 9–10 | Spreadsheet data migration dry-run, load testing (10k SKUs / 20 users), mobile responsiveness QA, security review, production deployment & staff onboarding. |

---

## 8. Key Risks & Mitigations

| Risk | Impact | Mitigation |
| :--- | :--- | :--- |
| **Negative-stock overrides abused routinely** | Erodes trust in ledger accuracy | Restrict overrides to Manager/Admin only, require mandatory reason, surface override count on Dashboard & Audit Log. |
| **Malformed CSV imports corrupting inventory** | Mass inaccurate deductions or duplicate SKUs | Mandatory dry-run validation preview with row-level errors and all-or-nothing transactional commits. |
| **Email alert fatigue** | Staff ignore low-stock notifications | Deduplicate alerts per `(SKU, location)` until restocked above reorder point; support daily digest mode. |
| **Race conditions during simultaneous floor scans** | Inventory drift or accidental negative stock | Enforce `SELECT ... FOR UPDATE` row locking on `inventory_balances` inside every stock movement transaction. |
| **Scope creep from v1.1 features** | Misses 6–10 week MVP target | Keep Stocktakes/Cycle Counts and Mobile Camera Scanning strictly in v1.1 backlog; validate data model supports them without building UI/workflows in v1. |
