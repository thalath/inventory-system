import uuid
from collections.abc import Generator
from typing import Annotated

import pytest
from fastapi import Depends, FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.config import settings
from app.core.db import engine, get_db
from app.core.deps import require_roles
from app.core.security import hash_password
from app.main import app
from app.models.audit import AuditLog
from app.models.enums import UserRole
from app.models.user import User
from app.services.audit import AuditService


@pytest.fixture()
def db_session() -> Generator[Session, None, None]:
    connection = engine.connect()
    transaction = connection.begin()
    session = Session(
        bind=connection,
        autoflush=False,
        autocommit=False,
        expire_on_commit=False,
        join_transaction_mode="create_savepoint",
    )
    try:
        yield session
    finally:
        session.close()
        transaction.rollback()
        connection.close()


@pytest.fixture()
def auth_client(db_session: Session) -> Generator[TestClient, None, None]:
    def override_get_db() -> Generator[Session, None, None]:
        yield db_session

    app.dependency_overrides[get_db] = override_get_db
    try:
        with TestClient(app) as test_client:
            yield test_client
    finally:
        app.dependency_overrides.clear()


def _create_user(
    db: Session,
    *,
    email: str,
    password: str = "StrongPass123!",
    role: UserRole = UserRole.MANAGER,
    is_active: bool = True,
) -> User:
    user = User(
        email=email,
        password_hash=hash_password(password),
        full_name=f"Test {role.value}",
        role=role,
        is_active=is_active,
    )
    db.add(user)
    db.flush()
    return user


@pytest.mark.integration
def test_login_sets_refresh_cookie_and_me_returns_profile(
    db_session: Session,
    auth_client: TestClient,
) -> None:
    email = f"manager-{uuid.uuid4().hex[:8]}@ims.local"
    user = _create_user(db_session, email=email, role=UserRole.MANAGER)
    assert user.password_hash.startswith("$argon2id$")

    # Case-insensitive email login
    response = auth_client.post(
        "/api/v1/auth/login",
        json={"email": email.upper(), "password": "StrongPass123!"},
    )

    assert response.status_code == 200
    body = response.json()
    assert body["token_type"] == "bearer"
    assert body["expires_in"] == settings.JWT_ACCESS_TOKEN_EXPIRE_MINUTES * 60
    assert body["user"]["id"] == str(user.id)
    assert body["user"]["email"] == email
    assert body["user"]["role"] == "MANAGER"

    set_cookie = response.headers.get("set-cookie", "")
    assert f"{settings.REFRESH_COOKIE_NAME}=" in set_cookie
    assert "httponly" in set_cookie.lower()
    assert "samesite=lax" in set_cookie.lower()

    me_response = auth_client.get(
        "/api/v1/auth/me",
        headers={"Authorization": f"Bearer {body['access_token']}"},
    )
    assert me_response.status_code == 200
    assert me_response.json()["id"] == str(user.id)
    assert me_response.json()["role"] == "MANAGER"


@pytest.mark.integration
def test_login_rejects_invalid_credentials_and_inactive_user(
    db_session: Session,
    auth_client: TestClient,
) -> None:
    active_email = f"active-{uuid.uuid4().hex[:8]}@ims.local"
    inactive_email = f"inactive-{uuid.uuid4().hex[:8]}@ims.local"
    _create_user(db_session, email=active_email, role=UserRole.STAFF, is_active=True)
    _create_user(db_session, email=inactive_email, role=UserRole.STAFF, is_active=False)

    wrong_pw = auth_client.post(
        "/api/v1/auth/login",
        json={"email": active_email, "password": "WrongPassword!"},
    )
    assert wrong_pw.status_code == 401
    assert wrong_pw.json()["code"] == "INVALID_CREDENTIALS"

    inactive_resp = auth_client.post(
        "/api/v1/auth/login",
        json={"email": inactive_email, "password": "StrongPass123!"},
    )
    assert inactive_resp.status_code == 401
    assert inactive_resp.json()["code"] == "INVALID_CREDENTIALS"


@pytest.mark.integration
def test_refresh_enforces_csrf_header_rotates_and_rejects_replay(
    db_session: Session,
    auth_client: TestClient,
) -> None:
    email = f"rotate-{uuid.uuid4().hex[:8]}@ims.local"
    _create_user(db_session, email=email, role=UserRole.ADMIN)

    login_resp = auth_client.post(
        "/api/v1/auth/login",
        json={"email": email, "password": "StrongPass123!"},
    )
    assert login_resp.status_code == 200
    first_cookie = auth_client.cookies.get(settings.REFRESH_COOKIE_NAME)
    assert first_cookie is not None

    # Missing X-Requested-With header is rejected
    no_csrf = auth_client.post("/api/v1/auth/refresh")
    assert no_csrf.status_code == 403
    assert no_csrf.json()["code"] == "CSRF_HEADER_REQUIRED"

    # Valid refresh rotates token
    refreshed = auth_client.post(
        "/api/v1/auth/refresh",
        headers={"X-Requested-With": "IMS"},
    )
    assert refreshed.status_code == 200
    second_cookie = auth_client.cookies.get(settings.REFRESH_COOKIE_NAME)
    assert second_cookie is not None
    assert second_cookie != first_cookie
    assert refreshed.json()["access_token"]

    # Replaying the rotated-out first refresh token fails
    replay = auth_client.post(
        "/api/v1/auth/refresh",
        headers={"X-Requested-With": "IMS"},
        cookies={settings.REFRESH_COOKIE_NAME: first_cookie},
    )
    assert replay.status_code == 401
    assert replay.json()["code"] == "INVALID_REFRESH_TOKEN"


@pytest.mark.integration
def test_logout_revokes_refresh_token_and_clears_cookie(
    db_session: Session,
    auth_client: TestClient,
) -> None:
    email = f"logout-{uuid.uuid4().hex[:8]}@ims.local"
    _create_user(db_session, email=email, role=UserRole.STAFF)

    login_resp = auth_client.post(
        "/api/v1/auth/login",
        json={"email": email, "password": "StrongPass123!"},
    )
    assert login_resp.status_code == 200
    original_cookie = auth_client.cookies.get(settings.REFRESH_COOKIE_NAME)
    assert original_cookie is not None

    no_csrf = auth_client.post("/api/v1/auth/logout")
    assert no_csrf.status_code == 403

    logout_resp = auth_client.post(
        "/api/v1/auth/logout",
        headers={"X-Requested-With": "IMS"},
    )
    assert logout_resp.status_code == 200
    assert logout_resp.json() == {"status": "ok"}

    # Replaying revoked cookie after logout fails
    replay = auth_client.post(
        "/api/v1/auth/refresh",
        headers={"X-Requested-With": "IMS"},
        cookies={settings.REFRESH_COOKIE_NAME: original_cookie},
    )
    assert replay.status_code == 401


@pytest.mark.integration
def test_require_roles_enforces_rbac_matrix(
    db_session: Session,
    auth_client: TestClient,
) -> None:
    admin = _create_user(
        db_session,
        email=f"admin-{uuid.uuid4().hex[:8]}@ims.local",
        role=UserRole.ADMIN,
    )
    manager = _create_user(
        db_session,
        email=f"mgr-{uuid.uuid4().hex[:8]}@ims.local",
        role=UserRole.MANAGER,
    )
    staff = _create_user(
        db_session,
        email=f"staff-{uuid.uuid4().hex[:8]}@ims.local",
        role=UserRole.STAFF,
    )

    rbac_app = FastAPI()

    @rbac_app.get("/protected")
    def protected_route(
        current_user: Annotated[
            User,
            Depends(require_roles(UserRole.ADMIN, UserRole.MANAGER)),
        ],
    ) -> dict[str, str]:
        return {"role": current_user.role.value}

    def override_get_db() -> Generator[Session, None, None]:
        yield db_session

    rbac_app.dependency_overrides[get_db] = override_get_db

    def _login(email: str) -> str:
        resp = auth_client.post(
            "/api/v1/auth/login",
            json={"email": email, "password": "StrongPass123!"},
        )
        assert resp.status_code == 200
        return str(resp.json()["access_token"])

    admin_token = _login(admin.email)
    manager_token = _login(manager.email)
    staff_token = _login(staff.email)

    with TestClient(rbac_app) as rbac_client:
        assert rbac_client.get("/protected").status_code == 401
        assert (
            rbac_client.get(
                "/protected",
                headers={"Authorization": f"Bearer {admin_token}"},
            ).status_code
            == 200
        )
        assert (
            rbac_client.get(
                "/protected",
                headers={"Authorization": f"Bearer {manager_token}"},
            ).status_code
            == 200
        )
        staff_resp = rbac_client.get(
            "/protected",
            headers={"Authorization": f"Bearer {staff_token}"},
        )
        assert staff_resp.status_code == 403


@pytest.mark.integration
def test_audit_service_logs_within_caller_transaction(db_session: Session) -> None:
    user = _create_user(
        db_session,
        email=f"audit-{uuid.uuid4().hex[:8]}@ims.local",
        role=UserRole.ADMIN,
    )
    committed_entity_id = str(uuid.uuid4())
    rolled_back_entity_id = str(uuid.uuid4())

    with db_session.begin_nested():
        AuditService.log(
            db_session,
            actor_user_id=user.id,
            action="TEST_COMMIT",
            entity_type="test_entity",
            entity_id=committed_entity_id,
            before={"qty": 1},
            after={"qty": 2},
            metadata={"source": "pytest"},
        )

    try:
        with db_session.begin_nested():
            AuditService.log(
                db_session,
                actor_user_id=user.id,
                action="TEST_ROLLBACK",
                entity_type="test_entity",
                entity_id=rolled_back_entity_id,
            )
            raise RuntimeError("force savepoint rollback")
    except RuntimeError:
        pass

    committed_row = db_session.scalar(
        select(AuditLog).where(AuditLog.entity_id == committed_entity_id)
    )
    rolled_back_row = db_session.scalar(
        select(AuditLog).where(AuditLog.entity_id == rolled_back_entity_id)
    )
    assert committed_row is not None
    assert committed_row.action == "TEST_COMMIT"
    assert committed_row.before_json == {"qty": 1}
    assert committed_row.after_json == {"qty": 2}
    assert committed_row.metadata_json == {"source": "pytest"}
    assert rolled_back_row is None
