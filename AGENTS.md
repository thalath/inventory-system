# AGENTS.md

## 1. Project Overview

This project uses:

- Backend: Python 3.12, FastAPI, SQLAlchemy 2.0
- Database: PostgreSQL 16
- Migrations: Alembic
- Frontend: Next.js 15, React, TypeScript
- Styling: Tailwind CSS v4
- API Client: openapi-fetch
- Infrastructure: Docker Compose, Caddy
- Testing: Pytest
- Code Quality: Ruff, Mypy, ESLint

### Documentation

Read `TASKS.md` first. Then read the relevant sections of:

- `PRD.md`
- `DESIGN.md`
- `PLAN.md`

Use these documents as the source of truth for product requirements, architecture, milestones, and implementation tasks.

Do not duplicate their contents in this file.

## 2. Architecture Rules

### Backend

- Keep business logic separate from API routes.
- Use SQLAlchemy 2.0 style.
- Use Pydantic for request and response schemas.
- Use dependency injection for database sessions.
- Keep database configuration centralized in `app/core/db.py`.
- Do not execute raw SQL unless necessary.
- Use Alembic for all database schema changes.

Suggested directory responsibilities:

- `app/api/`: API endpoints and routing.
- `app/core/`: Configuration, database, and shared infrastructure.
- `app/models/`: SQLAlchemy database models.
- `app/schemas/`: Pydantic request and response schemas.
- `app/services/`: Business logic and database operations.

Follow `DESIGN.md` if its defined structure differs.

### Frontend

- Use TypeScript strict mode.
- Use Next.js App Router.
- Keep API communication inside `src/lib/api/`.
- Use generated OpenAPI types.
- Avoid using `any`.
- Keep components small and reusable.
- Separate UI components from API communication and business logic.

### Database

- PostgreSQL is the source of truth.
- Never modify database schemas manually.
- Every schema change must have an Alembic migration.
- Do not modify existing migration history without explicit approval.
- Preserve existing data unless a task explicitly requires a data migration.

## 3. Coding Conventions

### Python

- Follow PEP 8.
- Use type hints.
- Prefer explicit return types.
- Use descriptive variable and function names.
- Keep functions focused on one responsibility.
- Follow Ruff formatting and linting rules.

### TypeScript

- Prefer named exports.
- Use interfaces or types for data structures.
- Avoid unnecessary type assertions.
- Use async/await for asynchronous operations.
- Handle loading, error, and empty states.

### General

- Avoid unnecessary abstractions.
- Avoid duplicated code.
- Do not introduce new dependencies without justification.
- Do not rewrite unrelated code.
- Prefer simple, maintainable implementations.

## 4. Development Workflow

1. Read `TASKS.md`.
2. Identify the requested task and its dependencies.
3. Read the relevant PRD, DESIGN, and PLAN sections.
4. Inspect the existing code before making changes.
5. Understand existing conventions before introducing new patterns.
6. Implement only the requested task.
7. Do not skip task dependencies.
8. Run relevant tests and quality checks.
9. Fix errors introduced by your changes.
10. Review the final Git diff.
11. Update `TASKS.md` only after acceptance criteria pass.

Never mark a task complete without verifying its acceptance criteria.

## 5. Task Scope

- Work only on the requested task.
- Do not implement future milestone tasks unless explicitly requested.
- Do not modify unrelated files.
- Preserve existing working functionality.
- Do not silently change architectural decisions.
- If requirements conflict, explain the conflict before making significant changes.
- If blocked, explain the problem instead of implementing an unapproved workaround.

## 6. Validation Commands

### Backend

Run from the project root:

```bash
ruff check backend
mypy backend/app
pytest backend/tests -v
```

### Frontend

Run from `frontend/`:

```bash
npm run lint
npm run typecheck
npm run build
```

### OpenAPI

Run from the project root:

```bash
python backend/scripts/export_openapi.py
```

Then from `frontend/`:

```bash
npm run codegen:api
```

### Docker

Run from the project root:

```bash
docker compose config
docker compose up --build -d
```

### Validation Rules

- Run relevant checks during development.
- Run the complete relevant test suite before completing a milestone.
- Never claim a test passed unless it was actually executed successfully.
- Report skipped tests and known failures.
- Do not hide pre-existing failures.

## 7. Documentation Rules

- Keep documentation consistent with the actual implementation.
- Update README.md when installation or setup procedures change.
- Update DESIGN.md when an approved architectural decision changes.
- Update TASKS.md when task status or acceptance criteria genuinely change.
- Never silently change locked decisions.

## 8. Security and Restrictions

- Never commit secrets or `.env` files.
- Never expose credentials in logs.
- Never delete existing migrations.
- Never rewrite Git history.
- Never force-push.
- Never remove database volumes without explicit permission.
- Never use `docker compose down -v` without explicit permission.
- Never change locked architectural decisions without approval.
- Never mark tasks complete based only on code generation.
- Ask before introducing major dependencies or architectural changes.
- Never run destructive database operations without explicit permission.
- Never disable security controls just to make tests pass.