import assert from "node:assert/strict";
import test from "node:test";

import {
  createApiClient,
  fetchHealthReady,
  resolveApiOrigin,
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
