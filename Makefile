.PHONY: up down seed lint test codegen check

PYTHON ?= python
COMPOSE ?= docker compose --env-file .env.example

up:
	$(COMPOSE) up --build -d

down:
	$(COMPOSE) down

seed:
	$(PYTHON) backend/scripts/seed_dev.py

lint:
	ruff check backend
	mypy --config-file backend/pyproject.toml backend/app
	npm --prefix frontend run lint
	npm --prefix frontend run typecheck

test:
	alembic -c backend/alembic.ini upgrade head
	pytest -c backend/pytest.ini backend/tests -v
	node --test "frontend/src/**/*.test.mts"

codegen:
	$(PYTHON) backend/scripts/export_openapi.py
	npm --prefix frontend run codegen:api

check: lint test codegen
	git diff --exit-code backend/openapi.json frontend/src/lib/api/schema.d.ts
	npm --prefix frontend run build
	$(COMPOSE) config -q
