import assert from "node:assert/strict";
import test from "node:test";

import {
  CSRF_HEADER_NAME,
  CSRF_HEADER_VALUE,
  clearAccessToken,
  createApiClient,
  createIdempotencyKey,
  fetchHealthReady,
  fetchLocations,
  getAccessToken,
  logoutRequest,
  refreshSessionRequest,
  resolveApiOrigin,
  setAccessToken,
  withAutoRefresh,
} from "./client.ts";

test("resolveApiOrigin normalizes relative and absolute API base URLs without duplicating /api/v1", () => {
  assert.equal(resolveApiOrigin({ publicBaseUrl: "/api/v1", isServer: false }), "");
  assert.equal(resolveApiOrigin({ publicBaseUrl: "/api/v1/", isServer: false }), "");
  assert.equal(
    resolveApiOrigin({ publicBaseUrl: "http://localhost:8000/api/v1", isServer: false }),
    "http://localhost:8000",
  );
  assert.equal(
    resolveApiOrigin({ publicBaseUrl: "http://localhost:8000/", isServer: false }),
    "http://localhost:8000",
  );
  assert.equal(
    resolveApiOrigin({
      internalUrl: "http://backend:8000",
      publicBaseUrl: "/api/v1",
      isServer: true,
    }),
    "http://backend:8000",
  );
  assert.equal(
    resolveApiOrigin({
      internalUrl: "http://backend:8000/api/v1/",
      publicBaseUrl: "/api/v1",
      isServer: true,
    }),
    "http://backend:8000",
  );
});

test("fetchHealthReady returns ok payload on HTTP 200", async () => {
  let requestedUrl = "";
  const mockFetch: typeof fetch = async (input) => {
    requestedUrl = input instanceof Request ? input.url : String(input);
    return new Response(
      JSON.stringify({
        status: "ok",
        db: "ok",
        org_name: "Default Organization",
        base_currency: "USD",
      }),
      {
        status: 200,
        headers: { "content-type": "application/json" },
      },
    );
  };

  const client = createApiClient({
    baseUrl: "http://backend:8000",
    fetch: mockFetch,
  });
  const result = await fetchHealthReady(client);

  assert.equal(requestedUrl, "http://backend:8000/api/v1/health/ready");
  assert.deepEqual(result, {
    ok: true,
    status: 200,
    data: {
      status: "ok",
      db: "ok",
      org_name: "Default Organization",
      base_currency: "USD",
    },
  });
});

test("fetchHealthReady returns structured error on HTTP 503", async () => {
  const mockFetch: typeof fetch = async () =>
    new Response(
      JSON.stringify({
        code: "DATABASE_UNAVAILABLE",
        message: "Database readiness check failed.",
        details: null,
      }),
      {
        status: 503,
        headers: { "content-type": "application/json" },
      },
    );

  const client = createApiClient({
    baseUrl: "http://backend:8000",
    fetch: mockFetch,
  });
  const result = await fetchHealthReady(client);

  assert.equal(result.ok, false);
  if (!result.ok) {
    assert.equal(result.status, 503);
    assert.equal(result.code, "DATABASE_UNAVAILABLE");
    assert.equal(result.message, "Database readiness check failed.");
  }
});

test("fetchHealthReady returns unreachable error when fetch rejects", async () => {
  const mockFetch: typeof fetch = async () => {
    throw new TypeError("Failed to fetch");
  };

  const client = createApiClient({
    baseUrl: "http://backend:8000",
    fetch: mockFetch,
  });
  const result = await fetchHealthReady(client);

  assert.equal(result.ok, false);
  if (!result.ok) {
    assert.equal(result.status, null);
    assert.equal(result.code, "API_UNREACHABLE");
    assert.match(result.message, /Failed to fetch/);
  }
});

test("createIdempotencyKey generates unique UUID strings", () => {
  const key1 = createIdempotencyKey();
  const key2 = createIdempotencyKey();
  const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

  assert.match(key1, uuidPattern);
  assert.match(key2, uuidPattern);
  assert.notEqual(key1, key2);
});

test("refreshSessionRequest and logoutRequest send X-Requested-With: IMS header", async () => {
  const seenHeaders: Array<{ url: string; csrf: string | null }> = [];
  const mockFetch: typeof fetch = async (input) => {
    const req = input instanceof Request ? input : new Request(String(input));
    seenHeaders.push({
      url: req.url,
      csrf: req.headers.get(CSRF_HEADER_NAME),
    });

    if (req.url.endsWith("/api/v1/auth/refresh")) {
      return new Response(
        JSON.stringify({
          access_token: "fresh-jwt-token",
          token_type: "bearer",
          expires_in: 900,
          user: {
            id: "00000000-0000-0000-0000-000000000001",
            email: "manager@ims.local",
            full_name: "Manager User",
            role: "MANAGER",
            is_active: true,
          },
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }

    return new Response(JSON.stringify({ status: "ok" }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  };

  const client = createApiClient({
    baseUrl: "http://backend:8000",
    fetch: mockFetch,
  });

  const refreshRes = await refreshSessionRequest(client);
  assert.equal(refreshRes.ok, true);

  const logoutRes = await logoutRequest(client);
  assert.equal(logoutRes.ok, true);

  assert.deepEqual(seenHeaders, [
    { url: "http://backend:8000/api/v1/auth/refresh", csrf: CSRF_HEADER_VALUE },
    { url: "http://backend:8000/api/v1/auth/logout", csrf: CSRF_HEADER_VALUE },
  ]);
});

test("withAutoRefresh retries once with refreshed access token after HTTP 401", async () => {
  const calls: Array<{ url: string; auth: string | null; csrf: string | null }> = [];
  let locationAttempts = 0;

  const mockFetch: typeof fetch = async (input) => {
    const req = input instanceof Request ? input : new Request(String(input));
    calls.push({
      url: req.url,
      auth: req.headers.get("authorization"),
      csrf: req.headers.get(CSRF_HEADER_NAME),
    });

    if (req.url.endsWith("/api/v1/auth/refresh")) {
      return new Response(
        JSON.stringify({
          access_token: "new-token-2",
          token_type: "bearer",
          expires_in: 900,
          user: {
            id: "00000000-0000-0000-0000-000000000001",
            email: "manager@ims.local",
            full_name: "Manager User",
            role: "MANAGER",
            is_active: true,
          },
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }

    locationAttempts += 1;
    if (locationAttempts === 1) {
      return new Response(
        JSON.stringify({
          code: "INVALID_TOKEN",
          message: "Expired token",
          details: null,
        }),
        { status: 401, headers: { "content-type": "application/json" } },
      );
    }

    return new Response(
      JSON.stringify({
        items: [
          {
            id: "00000000-0000-0000-0000-000000000010",
            code: "WH-MAIN",
            name: "Main Warehouse",
            address: null,
            is_active: true,
          },
        ],
        total: 1,
      }),
      { status: 200, headers: { "content-type": "application/json" } },
    );
  };

  const client = createApiClient({
    baseUrl: "http://backend:8000",
    fetch: mockFetch,
  });

  setAccessToken("expired-token-1");
  try {
    const result = await withAutoRefresh(
      (token) => fetchLocations(token, client),
      { client },
    );

    assert.equal(result.ok, true);
    if (result.ok) {
      assert.equal(result.data.total, 1);
      assert.equal(result.data.items[0]?.code, "WH-MAIN");
    }
    assert.equal(getAccessToken(), "new-token-2");
    assert.deepEqual(calls, [
      {
        url: "http://backend:8000/api/v1/locations",
        auth: "Bearer expired-token-1",
        csrf: null,
      },
      {
        url: "http://backend:8000/api/v1/auth/refresh",
        auth: null,
        csrf: CSRF_HEADER_VALUE,
      },
      {
        url: "http://backend:8000/api/v1/locations",
        auth: "Bearer new-token-2",
        csrf: null,
      },
    ]);
  } finally {
    clearAccessToken();
  }
});

test("withAutoRefresh clears token and notifies callback when refresh fails", async () => {
  let expiredCalled = false;
  const mockFetch: typeof fetch = async (input) => {
    const req = input instanceof Request ? input : new Request(String(input));
    if (req.url.endsWith("/api/v1/auth/refresh")) {
      return new Response(
        JSON.stringify({
          code: "INVALID_REFRESH_TOKEN",
          message: "Expired refresh token",
          details: null,
        }),
        { status: 401, headers: { "content-type": "application/json" } },
      );
    }
    return new Response(
      JSON.stringify({
        code: "INVALID_TOKEN",
        message: "Expired token",
        details: null,
      }),
      { status: 401, headers: { "content-type": "application/json" } },
    );
  };

  const client = createApiClient({
    baseUrl: "http://backend:8000",
    fetch: mockFetch,
  });

  setAccessToken("expired-token");
  const result = await withAutoRefresh(
    (token) => fetchLocations(token, client),
    {
      client,
      onSessionExpired: () => {
        expiredCalled = true;
      },
    },
  );

  assert.equal(result.ok, false);
  if (!result.ok) {
    assert.equal(result.status, 401);
  }
  assert.equal(getAccessToken(), null);
  assert.equal(expiredCalled, true);
});
