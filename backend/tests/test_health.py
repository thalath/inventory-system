from collections.abc import Generator
from typing import Any

import pytest
from fastapi.testclient import TestClient
from sqlalchemy.exc import OperationalError

from app.core.db import get_db
from app.main import app


def test_health_live_returns_200(client: TestClient) -> None:
    response = client.get("/api/v1/health/live")

    assert response.status_code == 200
    assert response.json() == {"status": "ok"}


@pytest.mark.integration
def test_health_ready_returns_200_with_seeded_org_settings(client: TestClient) -> None:
    response = client.get("/api/v1/health/ready")

    assert response.status_code == 200
    body = response.json()
    assert body["status"] == "ok"
    assert body["db"] == "ok"
    assert body["org_name"] == "Default Organization"
    assert body["base_currency"] == "USD"


def test_health_ready_returns_503_on_db_operational_error(client: TestClient) -> None:
    class FailingSession:
        def execute(self, *args: Any, **kwargs: Any) -> Any:
            raise OperationalError("SELECT 1", {}, Exception("database connection lost"))

    def override_get_db() -> Generator[Any, None, None]:
        yield FailingSession()

    app.dependency_overrides[get_db] = override_get_db
    response = client.get("/api/v1/health/ready")

    assert response.status_code == 503
    body = response.json()
    assert body["code"] == "DATABASE_UNAVAILABLE"
    assert body["message"] == "Database readiness check failed."
    assert body["details"] is None
