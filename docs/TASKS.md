# Milestone Tasks: M0 — Walking Skeleton (Runs, One Test, CI, Deployed)

| Field | Value |
| :--- | :--- |
| **Milestone** | [M0: Walking Skeleton](./PLAN.md#L42-L52) (Week 1) |
| **Source Docs** | [PRD.md](./PRD.md) · [DESIGN.md](./DESIGN.md) · [PLAN.md](./PLAN.md) |
| **Decisions Locked** | Staging on **Single Linux VPS (Docker Compose + Caddy auto-TLS via SSH)** · **pip / `pyproject.toml`** (Python) + **npm** (Frontend) |
| **Total Estimate** | ~8.5 hours across 10 vertical tasks (35–75 min each) |
| **Last Updated** | 2026-12-09 |

---

## Task Execution Order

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

### M0-9: GitHub Actions CI Pipeline (Lint, Typecheck, Postgres Test, OpenAPI Sync & Docker Build)
- **Estimate:** 60 min
- **Requirement:** [PLAN.md M0](./PLAN.md#L50)
- **Design:** [DESIGN.md §1.1](./DESIGN.md#L24)
- **Files (2):**
  1. `.github/workflows/ci.yml` (runs on PRs & pushes to `main`: `backend` job with Postgres 16 service container running `alembic upgrade head`, `ruff`, `mypy`, `pytest`; `openapi-sync` job verifying `export_openapi.py` + `npm run codegen:api` produce zero git diff; `frontend` job running `npm ci`, `lint`, `typecheck`, `build`; `docker-build` job running `docker compose build`)
  2. `Makefile` (local parity targets `up`, `test`, `lint`, `codegen`, `check`)
- **Done when:** Opening a PR runs `.github/workflows/ci.yml` with all jobs green; temporarily editing a schema field without re-running codegen causes the `openapi-sync` job to fail as expected.

---

### M0-10: Staging Linux VPS Provisioning & SSH Docker Compose Auto-TLS Deploy
- **Estimate:** 75 min
- **Requirement:** [PRD.md §6.1 & §6.2](./PRD.md#L211-L220) · [PLAN.md M0](./PLAN.md#L51-L52)
- **Design:** [DESIGN.md §1.2](./DESIGN.md#L27-L59) · [DESIGN.md §9.1](./DESIGN.md#L321-L324)
- **Files (3):**
  1. `docker-compose.prod.yml` (staging/prod overrides: `restart: unless-stopped`, internal-only `backend`/`frontend`/`postgres`, Caddy exposing `80`/`443` with persistent TLS cert volumes)
  2. `.github/workflows/deploy-staging.yml` (runs on `workflow_dispatch` or after green CI on `main`: SSHs to VPS, updates repo, executes `docker compose -f docker-compose.yml -f docker-compose.prod.yml run --rm migrate`, brings up updated services, and verifies `curl -sf https://$STAGING_DOMAIN/api/v1/health/ready`)
  3. `docs/DEPLOY.md` (VPS bootstrap checklist: Docker Engine + Compose plugin, UFW ports `22`/`80`/`443`, DNS A-record, server `.env` secrets, and required GitHub Secrets: `STAGING_HOST`, `STAGING_USER`, `STAGING_SSH_KEY`, `STAGING_DOMAIN`)
- **Done when:** Triggering `deploy-staging.yml` completes with exit code `0`, `curl -sf https://<STAGING_DOMAIN>/api/v1/health/ready` returns HTTP `200` over valid Caddy-issued HTTPS (`"db":"ok"`), and loading `https://<STAGING_DOMAIN>` in a browser renders the live status page (fulfilling the [M0 Demo](./PLAN.md#L52)).
