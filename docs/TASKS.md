# Milestone Tasks: Inventory Management System (IMS) — Lean v1

| Field | Value |
| :--- | :--- |
| **Source Docs** | [PRD.md](./PRD.md) · [DESIGN.md](./DESIGN.md) · [PLAN.md](./PLAN.md) |
| **Decisions Locked** | Staging on **Single Linux VPS (Docker Compose + Caddy auto-TLS via SSH)** · **pip / `pyproject.toml`** (Python) + **npm** (Frontend) |
| **Last Updated** | 2026-12-14 |

## Milestone Progress

| Milestone | Scope | Status | Progress |
| :--- | :--- | :---: | :---: |
| [M0: Walking Skeleton](#m0--walking-skeleton-runs-one-test-ci-deployed) | Runs, One Test, CI, Deployed (Week 1) | Complete | 10 / 10 |
| [M1: Riskiest Core](#m1--riskiest-core-immutable-stock-ledger-row-locks-mwa-costing--negative-stock-policy) | Ledger, MWA, Row Locks & Auth (Week 2) | In Progress | 9 / 10 |

---

## M0 — Walking Skeleton (Runs, One Test, CI, Deployed)

| Field | Value |
| :--- | :--- |
| **Milestone** | [M0: Walking Skeleton](./PLAN.md#L42-L52) (Week 1) |
| **Total Estimate** | ~8.5 hours across 10 vertical tasks (35–75 min each) |
| **Status** | Complete (`M0-1` – `M0-10` verified in workspace & staging) |

---

### M0 Task Execution Order

```mermaid
flowchart LR
    T1["M0-1: Compose & Caddy"] --> T2["M0-2: Backend & DB Layer"]
    T2 --> T3["M0-3: Alembic 0001_init"]
    T3 --> T4["M0-4: Health API & OpenAPI"]
    T4 --> T5["M0-5: Postgres Pytest"]
    T4 --> T6["M0-6: Next.js Scaffold"]
    T6 --> T7["M0-7: Typed Client & Status UI"]
    T5 --> T8["M0-8: Containers & Local E2E"]
    T7 --> T8
    T8 --> T9["M0-9: GitHub Actions CI"]
    T9 --> T10["M0-10: Staging VPS Deploy"]
```

---

### [x] M0-1: Root Workspace, Environment Template & Docker Compose Stack
- **Estimate:** 45 min
- **Requirement:** [PRD.md §6.1](./PRD.md#L206-L211) · [PLAN.md M0](./PLAN.md#L42-L52)
- **Design:** [DESIGN.md §1.2](./DESIGN.md#L27-L59) · [DESIGN.md §9.1](./DESIGN.md#L321-L324)
- **Files (4):**
  1. `.gitignore`
  2. `.env.example`
  3. `docker-compose.yml` (`postgres`, `migrate`, `backend`, `frontend`, `caddy` with healthchecks and named DB volume)
  4. `infra/Caddyfile` (routes `/api/*` → `backend:8000` and `/*` → `frontend:3000`; parameterized via `SITE_ADDRESS` so local uses `:80` and staging uses auto-TLS domain)
- **Done when:** `docker compose --env-file .env.example config` exits `0`, and `docker compose --env-file .env.example up -d postgres` starts PostgreSQL 16 and reaches `healthy` via `pg_isready`.

---

### [x] M0-2: Backend Package Config, Settings & SQLAlchemy 2.0 DB Layer
- **Estimate:** 60 min
- **Requirement:** [PRD.md §6.1](./PRD.md#L207-L209) · [PRD.md §3.3](./PRD.md#L78)
- **Design:** [DESIGN.md §2](./DESIGN.md#L63-L95) · [DESIGN.md §3.3](./DESIGN.md#L144-L155)
- **Files (5):**
  1. `backend/pyproject.toml` (Python 3.12, `fastapi`, `uvicorn[standard]`, `sqlalchemy>=2.0`, `psycopg[binary]`, `alembic`, `pydantic-settings`; dev extras: `pytest`, `httpx`, `ruff`, `mypy`; PEP 420 namespace package mypy config)
  2. `backend/Dockerfile` (Python 3.12-slim installing via `pip install --no-cache-dir .`)
  3. `backend/app/core/config.py` (`pydantic-settings` for `DATABASE_URL`, `CORS_ORIGINS`, `ENV`)
  4. `backend/app/core/db.py` (SQLAlchemy 2.0 `create_engine`, `SessionLocal`, `Base`, `get_db`)
  5. `backend/app/models/org_settings.py` (`OrgSettings` singleton model: `id=1`, `org_name`, `base_currency`, `max_active_locations`, `updated_at`)
- **Done when:** `pip install -e "backend[dev]"` succeeds, `ruff check backend` and `mypy backend/app` exit `0`, and `python -c "from app.core.db import Base; from app.models.org_settings import OrgSettings; assert 'org_settings' in Base.metadata.tables"` exits `0`.

---

### [x] M0-3: Alembic Setup & Initial `0001_init` Migration
- **Estimate:** 45 min
- **Requirement:** [PRD.md §6.1](./PRD.md#L207-L209) · [PLAN.md M0](./PLAN.md#L45)
- **Design:** [DESIGN.md §3.3](./DESIGN.md#L148) · [DESIGN.md §9.1](./DESIGN.md#L323)
- **Files (4):**
  1. `backend/alembic.ini`
  2. `backend/alembic/env.py` (loads `DATABASE_URL` from `app.core.config.settings` and targets `Base.metadata`)
  3. `backend/alembic/script.py.mako`
  4. `backend/alembic/versions/0001_init_org_settings.py` (creates `org_settings` with `CHECK (id = 1)` and seeds singleton row `id=1, org_name='Default Organization', base_currency='USD', max_active_locations=3`)
- **Done when:** Against the running Postgres container, `alembic -c backend/alembic.ini upgrade head`, `alembic -c backend/alembic.ini downgrade base`, and `alembic -c backend/alembic.ini upgrade head` all exit `0`, and querying `SELECT id, base_currency FROM org_settings;` returns `1 | USD`.

---

### [x] M0-4: FastAPI Health Endpoints & Deterministic OpenAPI Spec Export
- **Estimate:** 60 min
- **Requirement:** [PRD.md §6.1](./PRD.md#L207) · [PLAN.md M0](./PLAN.md#L46)
- **Design:** [DESIGN.md §1.1](./DESIGN.md#L20-L24) · [DESIGN.md §7](./DESIGN.md#L271-L279) · [DESIGN.md §8 (Health checks)](./DESIGN.md#L315)
- **Files (5):**
  1. `backend/app/schemas/health.py` (`LivenessResponse`, `ReadinessResponse` with `status`, `db`, `org_name`, `base_currency`)
  2. `backend/app/api/v1/health.py` (`GET /api/v1/health/live` → `200`; `GET /api/v1/health/ready` → executes `SELECT 1` + reads `org_settings`, returns `503` on DB error)
  3. `backend/app/main.py` (FastAPI app, CORS middleware, `/api/v1` router mount, standard `{code, message, details}` error handler)
  4. `backend/scripts/export_openapi.py` (exports sorted OpenAPI 3.1 JSON directly from `app.openapi()` without starting a server)
  5. `backend/openapi.json` (generated OpenAPI schema committed for CI drift checks)
- **Done when:** `uvicorn app.main:app --app-dir backend --port 8000` serves `GET /api/v1/health/ready` with HTTP `200` and `{"status":"ok","db":"ok","base_currency":"USD",...}`, and `python backend/scripts/export_openapi.py` writes `backend/openapi.json` containing `/api/v1/health/live` and `/api/v1/health/ready`.

---

### [x] M0-5: First Vertical Backend Integration Test Against PostgreSQL
- **Estimate:** 45 min
- **Requirement:** [PLAN.md M0](./PLAN.md#L49)
- **Design:** [DESIGN.md §2](./DESIGN.md#L82) · [DESIGN.md §8](./DESIGN.md#L315)
- **Files (3):**
  1. `backend/pytest.ini` (test discovery paths & markers)
  2. `backend/tests/conftest.py` (session fixture running `alembic upgrade head` against real Postgres + FastAPI `TestClient`)
  3. `backend/tests/test_health.py` (asserts `/api/v1/health/live` returns `200`, `/api/v1/health/ready` returns `200` with `db == "ok"` and seeded `base_currency == "USD"`, and returns `503` when DB session raises an operational error)
- **Done when:** `pytest backend/tests/test_health.py -v` passes all 3 test cases against a live PostgreSQL 16 instance with exit code `0`.

---

### [x] M0-6: Next.js 15 Frontend Scaffold (TypeScript + Tailwind CSS)
- **Estimate:** 45 min
- **Requirement:** [PRD.md §6.1](./PRD.md#L208) · [PLAN.md M0](./PLAN.md#L47)
- **Design:** [DESIGN.md §1.1](./DESIGN.md#L21) · [DESIGN.md §2](./DESIGN.md#L84-L90)
- **Files (5):**
  1. `frontend/package.json` (`next`, `react`, `react-dom`, `openapi-fetch`, `tailwindcss`, `@tailwindcss/postcss`, `typescript`, `eslint`, `eslint-config-next`, `openapi-typescript`; scripts: `dev`, `build`, `lint`, `typecheck`, `codegen:api`)
  2. `frontend/tsconfig.json` (strict mode + `@/*` alias)
  3. `frontend/next.config.ts` (`output: "standalone"`)
  4. `frontend/postcss.config.mjs` (`@tailwindcss/postcss` plugin)
  5. `frontend/src/app/globals.css` (Tailwind v4 import + base theme tokens)
- **Done when:** Running `npm install` (generating `package-lock.json`), `npm run typecheck`, and `npm run lint` inside `frontend/` all exit `0`.

---

### [x] M0-7: Generated Typed OpenAPI Client & Live Health Status Page
- **Estimate:** 45 min
- **Requirement:** [PRD.md §6.1](./PRD.md#L208) · [PLAN.md M0](./PLAN.md#L46-L47)
- **Design:** [DESIGN.md §1.1](./DESIGN.md#L24) · [DESIGN.md §6](./DESIGN.md#L267)
- **Files (4):**
  1. `frontend/src/lib/api/schema.d.ts` (auto-generated from `../backend/openapi.json` via `npm run codegen:api`)
  2. `frontend/src/lib/api/client.ts` (typed `openapi-fetch` client pointing to `/api/v1` via Caddy or `NEXT_PUBLIC_API_BASE_URL`)
  3. `frontend/src/app/layout.tsx` (responsive root HTML layout shell)
  4. `frontend/src/app/page.tsx` (status landing page fetching `GET /api/v1/health/ready` via typed client and displaying API status, DB status, org name, and currency)
- **Done when:** `npm run codegen:api && npm run typecheck && npm run build` inside `frontend/` exits `0`, and `git diff --exit-code frontend/src/lib/api/schema.d.ts` exits `0`.

---

### [x] M0-8: Frontend Production Dockerfile & Full Local Docker Compose Verification
- **Estimate:** 35 min
- **Requirement:** [PRD.md §6.1](./PRD.md#L211) · [PLAN.md M0](./PLAN.md#L51-L52)
- **Design:** [DESIGN.md §1.2](./DESIGN.md#L27-L59) · [DESIGN.md §9.1](./DESIGN.md#L321-L323)
- **Files (3):**
  1. `frontend/Dockerfile` (multi-stage Node 22-alpine using `npm ci`, `npm run build`, and Next.js standalone runner)
  2. `frontend/.dockerignore`
  3. `backend/.dockerignore`
- **Done when:** `docker compose --env-file .env.example up --build -d` runs `migrate` to completion, brings `postgres`, `backend`, `frontend`, and `caddy` up cleanly, `curl -sf http://localhost/api/v1/health/ready` returns HTTP `200` (`"db":"ok"`), and opening `http://localhost` displays the green live status page.

---

### [x] M0-9: GitHub Actions CI Pipeline (Lint, Typecheck, Postgres Test, OpenAPI Sync & Docker Build)
- **Estimate:** 60 min
- **Requirement:** [PLAN.md M0](./PLAN.md#L50)
- **Design:** [DESIGN.md §1.1](./DESIGN.md#L24)
- **Files (2):**
  1. `.github/workflows/ci.yml` (runs on PRs & pushes to `main`: `backend` job with Postgres 16 service container running `alembic upgrade head`, `ruff`, `mypy`, `pytest`; `openapi-sync` job verifying `export_openapi.py` + `npm run codegen:api` produce zero git diff; `frontend` job running `npm ci`, `lint`, `typecheck`, `build`; `docker-build` job running `docker compose build`)
  2. `Makefile` (local parity targets `up`, `test`, `lint`, `codegen`, `check`)
- **Done when:** Opening a PR runs `.github/workflows/ci.yml` with all jobs green; temporarily editing a schema field without re-running codegen causes the `openapi-sync` job to fail as expected.

---

### [x] M0-10: Staging Linux VPS Provisioning & SSH Docker Compose Auto-TLS Deploy
- **Estimate:** 75 min
- **Requirement:** [PRD.md §6.1 & §6.2](./PRD.md#L211-L220) · [PLAN.md M0](./PLAN.md#L51-L52)
- **Design:** [DESIGN.md §1.2](./DESIGN.md#L27-L59) · [DESIGN.md §9.1](./DESIGN.md#L321-L324)
- **Files (3):**
  1. `docker-compose.prod.yml` (staging/prod overrides: `restart: unless-stopped`, internal-only `backend`/`frontend`/`postgres`, Caddy exposing `80`/`443` with persistent TLS cert volumes)
  2. `.github/workflows/deploy-staging.yml` (runs on `workflow_dispatch` or after green CI on `main`: SSHs to VPS, updates repo, executes `docker compose -f docker-compose.yml -f docker-compose.prod.yml run --rm migrate`, brings up updated services, and verifies `curl -sf https://$STAGING_DOMAIN/api/v1/health/ready`)
  3. `docs/DEPLOY.md` (VPS bootstrap checklist: Docker Engine + Compose plugin, UFW ports `22`/`80`/`443`, DNS A-record, server `.env` secrets, and required GitHub Secrets: `STAGING_HOST`, `STAGING_USER`, `STAGING_SSH_KEY`, `STAGING_DOMAIN`)
- **Done when:** Triggering `deploy-staging.yml` completes with exit code `0`, `curl -sf https://<STAGING_DOMAIN>/api/v1/health/ready` returns HTTP `200` over valid Caddy-issued HTTPS (`"db":"ok"`), and loading `https://<STAGING_DOMAIN>` in a browser renders the live status page (fulfilling the [M0 Demo](./PLAN.md#L52)).

---

## M1 — Riskiest Core: Immutable Stock Ledger, Row Locks, MWA Costing & Negative-Stock Policy

| Field | Value |
| :--- | :--- |
| **Milestone** | [M1: Riskiest Flow First](./PLAN.md#L56-L69) (Week 2) |
| **Source Docs** | [PRD.md §2.2, §4.3, §4.7, §5](./PRD.md) · [DESIGN.md §3, §4.1, §5, §6, §7](./DESIGN.md) · [PLAN.md M1](./PLAN.md#L56-L69) |
| **Total Estimate** | ~10 hours across 10 vertical tasks (45–75 min each) |
| **Scope Notes** | `products.default_supplier_id` FK is deferred to M3 (`suppliers` table); `email_outbox` low-stock alert enqueueing inside `LedgerService` is deferred to M5 (`alert_configs`/`email_outbox`); login lockout/rate-limiting hardening is deferred to M6. |

---

### M1 Task Execution Order

```mermaid
flowchart LR
    T1["M1-T1: Schema & Triggers"] --> T2["M1-T2: Auth, RBAC & Audit"]
    T2 --> T3["M1-T3: Dev Seed & Read APIs"]
    T2 --> T4["M1-T4: Ledger, MWA & Locks"]
    T3 --> T5["M1-T5: Movement APIs & OpenAPI"]
    T4 --> T5
    T5 --> T6["M1-T6: 20-Worker Concurrency Tests"]
    T5 --> T7["M1-T7: Auth UI & App Shell"]
    T7 --> T8["M1-T8: Receive & Deduct UI"]
    T8 --> T9["M1-T9: Adjust & Transfer UI"]
    T6 --> T10["M1-T10: E2E, CI & Staging Demo"]
    T9 --> T10
```

---

### [x] M1-T1: M1 Database Schema, SQLAlchemy Models & Append-Only Ledger Triggers
- **Estimate:** 75 min
- **Requirement:** [PRD.md §4.3 & §5](./PRD.md#L109-L201) · [PLAN.md M1](./PLAN.md#L59)
- **Design:** [DESIGN.md §3.1–§3.4](./DESIGN.md#L99-L170)
- **Files (10):**
  1. `backend/app/models/enums.py` (`UserRole`, `CatalogStatus`, `MovementType`, `ReasonCode`, `ReferenceType`)
  2. `backend/app/models/user.py` (`User`, `RefreshToken`)
  3. `backend/app/models/location.py` (`Location`)
  4. `backend/app/models/catalog.py` (`Product`, `ProductVariant` — without `default_supplier_id` FK until M3)
  5. `backend/app/models/inventory.py` (`InventoryBalance`, `StockMovement`)
  6. `backend/app/models/audit.py` (`AuditLog`, `IdempotencyKey`)
  7. `backend/app/models/__init__.py` (exports all ORM models for Alembic metadata discovery)
  8. `backend/alembic/env.py` (imports `app.models` so all M1 tables are registered on `Base.metadata`)
  9. `backend/alembic/versions/0002_m1_ledger_auth_schema.py` (creates all 9 tables, PostgreSQL enums, case-insensitive unique indexes on `LOWER(email)`, `LOWER(code)`, `LOWER(sku)`, partial unique index on `barcode WHERE barcode IS NOT NULL`, check constraints `quantity_delta <> 0`, `unit_cost >= 0`, `reorder_point >= 0`, `target_stock_level IS NULL OR target_stock_level >= reorder_point`, `is_negative_override = false OR override_reason IS NOT NULL`, and `prevent_ledger_mutation()` `BEFORE UPDATE OR DELETE` triggers raising `ERRCODE = '42501'` on `stock_movements` and `audit_logs`)
  10. `backend/tests/test_ledger_immutability.py` (verifies `stock_movements` and `audit_logs` reject SQL `UPDATE` and `DELETE` with PostgreSQL error `42501`, and verifies check constraints reject `quantity_delta = 0`, negative `unit_cost`, and `is_negative_override = true` with NULL `override_reason`)
- **Done when:** `alembic -c backend/alembic.ini upgrade head`, `downgrade 0001_init_org_settings`, and `upgrade head` all exit `0`; `ruff check backend`, `mypy backend/app`, and `pytest backend/tests/test_ledger_immutability.py -v` all pass with exit code `0`.

---

### [x] M1-T2: Authentication (Argon2id, Rotating Refresh Cookie, CSRF), RBAC & Audit Service
- **Estimate:** 75 min
- **Requirement:** [PRD.md §2.2 & §4.7](./PRD.md#L42-L57) · [PLAN.md M1](./PLAN.md#L61-L62)
- **Design:** [DESIGN.md §5](./DESIGN.md#L246-L256) · [DESIGN.md §8 (Auth)](./DESIGN.md#L289)
- **Files (10):**
  1. `backend/pyproject.toml` (add `argon2-cffi`, `PyJWT`, `email-validator`)
  2. `.env.example` (add `JWT_SECRET_KEY`, `JWT_ACCESS_TOKEN_EXPIRE_MINUTES`, `REFRESH_TOKEN_EXPIRE_DAYS`, `COOKIE_SECURE`)
  3. `backend/app/core/config.py` (settings for `JWT_SECRET_KEY`, `JWT_ACCESS_TOKEN_EXPIRE_MINUTES=15`, `REFRESH_TOKEN_EXPIRE_DAYS=7`, `COOKIE_SECURE`, `REFRESH_COOKIE_NAME`)
  4. `backend/app/core/security.py` (Argon2id password hashing/verification, HS256 JWT access token creation/validation, opaque refresh token generator + SHA-256 hashing)
  5. `backend/app/core/deps.py` (`get_current_user`, `require_roles(*roles)` FastAPI dependencies)
  6. `backend/app/services/audit.py` (`AuditService.log(db, actor_user_id, action, entity_type, entity_id, before, after, metadata)` executing in the caller's transaction)
  7. `backend/app/schemas/auth.py` (`LoginRequest`, `AuthTokenResponse`, `UserMeResponse`)
  8. `backend/app/api/v1/auth.py` (`POST /api/v1/auth/login`, `POST /api/v1/auth/refresh` enforcing `X-Requested-With: IMS` CSRF header + rotating `refresh_tokens`, `POST /api/v1/auth/logout` revoking token & clearing cookie, `GET /api/v1/auth/me`)
  9. `backend/app/main.py` (mount `auth_router` under `/api/v1`)
  10. `backend/tests/test_auth.py` (tests valid/invalid login, inactive user rejection, refresh cookie rotation + replay rejection, missing `X-Requested-With` returning `403`, logout token revocation, `/me`, and `require_roles` `200`/`403` behavior)
- **Done when:** `ruff check backend`, `mypy backend/app`, and `pytest backend/tests/test_auth.py -v` all exit `0` against PostgreSQL.

---

### [x] M1-T3: Idempotent Dev Seed Script & Read-Only Movement Lookup Endpoints
- **Estimate:** 50 min
- **Requirement:** [PRD.md §2.2 & §4.3](./PRD.md#L42-L57) · [PLAN.md M1](./PLAN.md#L59)
- **Design:** [DESIGN.md §7](./DESIGN.md#L271-L279) · [DESIGN.md §8](./DESIGN.md#L293-L300)
- **Files (6):**
  1. `backend/scripts/seed_dev.py` (idempotent seed creating 3 test users — `admin@ims.local` (`ADMIN`), `manager@ims.local` (`MANAGER`), `staff@ims.local` (`STAFF`) — 2 active locations `WH-MAIN` Main Warehouse & `STORE-01` Storefront, and sample products/SKU variants with initial balances)
  2. `Makefile` (add `seed` target invoking `backend/scripts/seed_dev.py`)
  3. `backend/app/schemas/lookup.py` (`LocationSummary`, `VariantBalanceSummary`, `ProductVariantOption`, `MovementReadItem`, `PaginatedMovementsResponse`)
  4. `backend/app/api/v1/lookup.py` (authenticated read-only endpoints for M1 screens: `GET /api/v1/locations` returning active locations, `GET /api/v1/products` returning active products with variants, `unit_cost`, and per-location `on_hand_qty`, and `GET /api/v1/movements` returning paginated recent ledger rows)
  5. `backend/app/main.py` (mount read-only routers under `/api/v1`)
  6. `backend/tests/test_seed_and_lookup.py` (verifies running `seed_dev` twice is idempotent with exact expected counts and verifies authenticated `GET /locations`, `GET /products`, `GET /movements` responses & unauthenticated `401`)
- **Done when:** Running `python backend/scripts/seed_dev.py` twice in a row exits `0` without duplicates, and `ruff check backend`, `mypy backend/app`, and `pytest backend/tests/test_seed_and_lookup.py -v` all pass.

---

### [x] M1-T4: Transactional `LedgerService` — MWA Costing, Row Locks, Negative-Stock Policy & Idempotency
- **Estimate:** 75 min
- **Requirement:** [PRD.md §4.3](./PRD.md#L109-L133) · [PLAN.md M1](./PLAN.md#L62-L66)
- **Design:** [DESIGN.md §3.3 (idempotency_keys)](./DESIGN.md#L154) · [DESIGN.md §4.1](./DESIGN.md#L175-L200)
- **Files (5):**
  1. `backend/app/services/mwa.py` (pure Python `Decimal` MWA calculator using `ROUND_HALF_UP` to 4 decimal places: `C_new = C_in` when `Q_curr <= 0`, else `((Q_curr * C_curr) + (Q_in * C_in)) / (Q_curr + Q_in)`)
  2. `backend/app/services/idempotency.py` (`IdempotencyService` reading/persisting `(key, user_id, endpoint, response_status, response_body)` in `idempotency_keys` within the same transaction, preventing duplicate commits on retries and rejecting conflicting cross-endpoint key reuse)
  3. `backend/app/services/ledger.py` (`LedgerService` with `receive()`, `deduct()`, `adjust()`, `transfer()` executing inside one ACID transaction: active variant/location guards, `INSERT ... ON CONFLICT DO NOTHING` balance ensure, deterministic `SELECT ... FOR UPDATE` locking — variant + all balances ordered by `location_id ASC` for `RECEIVE`, single balance for `DEDUCT`/`ADJUST`, sorted `[source_location_id, dest_location_id]` UUID ascending for `TRANSFER` — negative-stock policy (`403` for Staff override, `409 NEGATIVE_STOCK_BLOCKED` with `{on_hand_qty, requested_delta}`, Manager/Admin override requiring non-blank `override_reason`), MWA update on `RECEIVE` with `unit_cost_snapshot = C_in` and unchanged cost on other movements, paired `TRANSFER_OUT`/`TRANSFER_IN` with shared `transfer_group_id`, and `AuditService.log()` in the same transaction)
  4. `backend/tests/test_mwa.py` (unit tests for MWA math: `$10.00 x 10 + $14.00 x 10 = $12.0000`, `Q_curr <= 0` reset to `C_in`, 4-decimal `ROUND_HALF_UP`, zero-cost receipt)
  5. `backend/tests/test_ledger_service.py` (Postgres integration tests covering `receive`, `deduct`, `adjust`, `transfer`, negative-stock block & override, archived variant/inactive location rejection, audit log creation in same transaction, and rollback atomicity)
- **Done when:** `ruff check backend`, `mypy backend/app`, and `pytest backend/tests/test_mwa.py backend/tests/test_ledger_service.py -v` all exit `0`.

---

### [x] M1-T5: Movement API Endpoints (`receive`, `deduct`, `adjust`, `transfer`) & OpenAPI Contract Export
- **Estimate:** 60 min
- **Requirement:** [PRD.md §2.2 & §4.3](./PRD.md#L42-L57) · [PLAN.md M1](./PLAN.md#L62-L66)
- **Design:** [DESIGN.md §4.1](./DESIGN.md#L175-L200) · [DESIGN.md §7](./DESIGN.md#L271-L279) · [DESIGN.md §8 (Movements)](./DESIGN.md#L297-L300)
- **Files (5):**
  1. `backend/app/schemas/movements.py` (`ReceiveRequest`, `DeductRequest`, `AdjustRequest`, `TransferRequest`, `MovementResultResponse`, `TransferResultResponse`)
  2. `backend/app/api/v1/movements.py` (`POST /api/v1/movements/receive`, `POST /api/v1/movements/deduct`, `POST /api/v1/movements/adjust`, `POST /api/v1/movements/transfer` with `Depends(require_roles(...))`, optional/validated `Idempotency-Key` header, and `409`/`403` structured error envelopes)
  3. `backend/app/main.py` (mount `movements_router` under `/api/v1`)
  4. `backend/openapi.json` (regenerated via `python backend/scripts/export_openapi.py`)
  5. `backend/tests/test_movements_api.py` (end-to-end HTTP integration tests verifying RBAC matrix for `ADMIN`/`MANAGER`/`STAFF`, Staff `403` on `/adjust` and on negative-stock override, Manager `409 NEGATIVE_STOCK_BLOCKED` then `201` with `override_reason`, MWA recalculation via `/receive`, atomic `/transfer` returning both legs + `transfer_group_id`, and `Idempotency-Key` replay returning the cached response without double-mutating balances)
- **Done when:** `python backend/scripts/export_openapi.py` updates `backend/openapi.json` with all auth, lookup, and movement routes; `ruff check backend`, `mypy backend/app`, and `pytest backend/tests/test_movements_api.py -v` all pass with exit code `0`.

---

### [x] M1-T6: 20-Concurrent-Worker PostgreSQL Race-Condition & Deadlock Stress Test
- **Estimate:** 50 min
- **Requirement:** [PRD.md §4.3 & §6.2](./PRD.md#L131-L133) · [PLAN.md M1](./PLAN.md#L67)
- **Design:** [DESIGN.md §4.1](./DESIGN.md#L181-L185) · [DESIGN.md §9.2](./DESIGN.md#L332)
- **Files (2):**
  1. `backend/tests/test_ledger_concurrency.py` (uses `ThreadPoolExecutor(max_workers=20)` with independent DB sessions against live PostgreSQL 16 to run:
     - **20 concurrent deductions** of `1` unit against a starting balance of `10` → asserts exactly `10` succeed, `10` fail with `409 NEGATIVE_STOCK_BLOCKED`, final `on_hand_qty == 0`, and `SUM(stock_movements.quantity_delta) == 0`;
     - **20 concurrent bidirectional transfers** (`10` from Location A → B and `10` from Location B → A simultaneously) → asserts `0` PostgreSQL deadlocks (`40P01`), all `20` succeed, and total stock across A + B is conserved;
     - **20 concurrent receipts** at differing unit costs → asserts final `on_hand_qty` equals exact sum of all receipts and final `unit_cost` equals exact `Decimal` total value / total qty)
  2. `backend/pytest.ini` (add `concurrency` marker if needed so CI runs it by default and devs can also filter `-m concurrency`)
- **Done when:** `pytest backend/tests/test_ledger_concurrency.py -v` passes reliably across 3 consecutive runs against live PostgreSQL with zero balance drift and zero deadlocks.

---

### [x] M1-T7: Typed Frontend Auth Client, `useAuth`, `/login` & Responsive App Shell
- **Estimate:** 65 min
- **Requirement:** [PRD.md §2.1, §2.2 & §4.7](./PRD.md#L38-L57) · [PLAN.md M1](./PLAN.md#L68)
- **Design:** [DESIGN.md §5 & §6](./DESIGN.md#L246-L268) · [DESIGN.md §8 (Auth)](./DESIGN.md#L289)
- **Files (7):**
  1. `frontend/src/lib/api/schema.d.ts` (regenerated via `npm run codegen:api` from `backend/openapi.json`)
  2. `frontend/src/lib/api/client.ts` (attach in-memory bearer token, `credentials: "include"`, automatic silent refresh via `POST /api/v1/auth/refresh` with `X-Requested-With: IMS` on `401`, `createIdempotencyKey()` UUID helper, and typed auth/lookup/movement API wrappers)
  3. `frontend/src/hooks/use-auth.tsx` (`AuthProvider` + `useAuth` hook bootstrapping session via `/auth/refresh` + `/auth/me`, handling login/logout, and exposing current user + role helpers)
  4. `frontend/src/components/app-shell.tsx` (responsive layout: left sidebar on desktop `>=1280px`, collapsible mobile drawer + quick nav bar on `>=375px`, user name + role badge, logout button, links to `/movements/receive`, `/movements/deduct`, `/movements/adjust` [Manager/Admin only], `/movements/transfer`, and `/`)
  5. `frontend/src/app/layout.tsx` (wrap app in `AuthProvider`)
  6. `frontend/src/app/login/page.tsx` (email/password login form with loading/error states, redirects authenticated users to `/movements/receive`)
  7. `frontend/src/lib/api/client.test.mts` (unit tests for `X-Requested-With: IMS` refresh header, `401` retry, and `Idempotency-Key` generation)
- **Done when:** Inside `frontend/`, `npm run codegen:api`, `npm run lint`, `npm run typecheck`, `npm run build`, and client unit tests all exit `0`, and `git diff --exit-code frontend/src/lib/api/schema.d.ts` exits `0`.

---

### [x] M1-T8: Receive & Deduct Screens (`/movements/receive`, `/movements/deduct`) & Negative-Stock Override Modal
- **Estimate:** 65 min
- **Requirement:** [PRD.md §4.3](./PRD.md#L109-L133) · [PLAN.md M1](./PLAN.md#L68-L69)
- **Design:** [DESIGN.md §4.1 & §6](./DESIGN.md#L175-L200) · [DESIGN.md §8 (Receive & Deduct)](./DESIGN.md#L297-L298)
- **Files (5):**
  1. `frontend/src/lib/mwa.ts` (client-side preview helper mirroring backend `Decimal` MWA formula for live projected cost display on Receive)
  2. `frontend/src/components/negative-stock-override-modal.tsx` (modal showing current on-hand vs. requested delta, mandatory `override_reason` textarea, and confirm submit; rendered only for `ADMIN`/`MANAGER`)
  3. `frontend/src/components/movement-selector-fields.tsx` (reusable location + SKU variant selector displaying current `on_hand_qty` at selected location, total stock across locations, and current `unit_cost`)
  4. `frontend/src/app/movements/receive/page.tsx` (Receive form with live projected MWA preview, `Idempotency-Key` per submit action, error/loading states, and success banner showing updated balance + new MWA cost)
  5. `frontend/src/app/movements/deduct/page.tsx` (Deduct form with optional reference/notes, `Idempotency-Key`, Staff-friendly blocked banner on `409`/`403`, and Manager/Admin trigger for `NegativeStockOverrideModal` re-submitting with `allow_negative_override: true` + `override_reason`)
- **Done when:** Inside `frontend/`, `npm run lint`, `npm run typecheck`, and `npm run build` exit `0`; manually testing against the local stack confirms live MWA preview updates from `$10.00` to `$12.00` on receiving 10 units at `$14.00`, Staff is blocked on negative deduction, and Manager can override with a mandatory reason.

---

### [x] M1-T9: Adjust & Transfer Screens (`/movements/adjust`, `/movements/transfer`) & Recent Movements Table
- **Estimate:** 55 min
- **Requirement:** [PRD.md §2.2 & §4.3](./PRD.md#L42-L57) · [PLAN.md M1](./PLAN.md#L68-L69)
- **Design:** [DESIGN.md §4.1 & §6](./DESIGN.md#L175-L200) · [DESIGN.md §8 (Adjust & Transfer)](./DESIGN.md#L299-L300)
- **Files (5):**
  1. `frontend/src/components/recent-movements-table.tsx` (compact recent ledger table fetching `GET /api/v1/movements` showing timestamp, SKU, location, type badge, signed delta, `balance_after`, `unit_cost_snapshot`, `is_negative_override` badge, and actor)
  2. `frontend/src/app/movements/adjust/page.tsx` (Manager/Admin-only screen with Staff access-denied notice, signed `quantity_delta` input rejecting `0`, mandatory `reason_code` dropdown + mandatory note, `NegativeStockOverrideModal` when reducing below zero, `Idempotency-Key`, and live recent movements feed)
  3. `frontend/src/app/movements/transfer/page.tsx` (Source & destination location selectors preventing same-location transfer, live before/after balances for both locations, `NegativeStockOverrideModal` for Manager/Admin if source goes negative, `Idempotency-Key`, paired `transfer_group_id` confirmation banner, and live recent movements feed)
  4. `frontend/src/app/movements/receive/page.tsx` (embed `RecentMovementsTable` refreshed after each committed receipt)
  5. `frontend/src/app/movements/deduct/page.tsx` (embed `RecentMovementsTable` refreshed after each committed deduction)
- **Done when:** Inside `frontend/`, `npm run lint`, `npm run typecheck`, and `npm run build` exit `0`; Adjust enforces Manager/Admin + mandatory reason/note, Transfer moves stock atomically between Warehouse and Storefront, and the recent movements table immediately reflects every committed ledger entry.

---

### [ ] M1-T10: M1 Full Verification, CI Green & Staging Demo Walkthrough
- **Estimate:** 45 min
- **Requirement:** [PLAN.md M1 Demo & §3 Definition of Done](./PLAN.md#L69)
- **Design:** [DESIGN.md §9.1 & §9.2](./DESIGN.md#L321-L333)
- **Files (2):**
  1. `docs/DEPLOY.md` (document M1 staging env vars: `JWT_SECRET_KEY`, `COOKIE_SECURE=true`, and optional one-time staging demo seed command)
  2. `docs/TASKS.md` (verify all `M1-T1`–`M1-T10` acceptance criteria and mark M1 complete)
- **Done when:**
  - Local parity checks pass: `ruff check backend`, `mypy backend/app`, `pytest backend/tests -v` (including 20-worker concurrency & trigger tests), `python backend/scripts/export_openapi.py` + `npm run codegen:api` zero git diff, `npm run lint`, `npm run typecheck`, `npm run build`, and `docker compose --env-file .env.example up --build -d`.
  - GitHub Actions `CI` workflow is green on PR/main and `Deploy Staging` succeeds on the VPS (`alembic upgrade head` applies `0002` cleanly).
  - Full [M1 Demo](./PLAN.md#L69) verified live on staging: Staff blocked deducting below zero; Manager receives 10 units @ `$10.00` then 10 units @ `$14.00` (MWA `$12.00`), transfers 5 units atomically between Warehouse & Storefront, executes a reason-coded adjustment and a negative-stock override, and 20-worker concurrency + DB ledger immutability tests pass cleanly.
