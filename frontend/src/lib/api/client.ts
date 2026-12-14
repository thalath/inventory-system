import createClient, { type Client, type ClientOptions } from "openapi-fetch";

import type { components, paths } from "./schema";

export type ApiClient = Client<paths>;
export type LivenessResponse = components["schemas"]["LivenessResponse"];
export type ReadinessResponse = components["schemas"]["ReadinessResponse"];
export type ApiErrorResponse = components["schemas"]["ErrorResponse"];

export type UserRole = components["schemas"]["UserRole"];
export type UserMeResponse = components["schemas"]["UserMeResponse"];
export type AuthTokenResponse = components["schemas"]["AuthTokenResponse"];
export type LogoutResponse = components["schemas"]["LogoutResponse"];
export type LocationSummary = components["schemas"]["LocationSummary"];
export type LocationsListResponse = components["schemas"]["LocationsListResponse"];
export type VariantBalanceSummary = components["schemas"]["VariantBalanceSummary"];
export type ProductVariantOption = components["schemas"]["ProductVariantOption"];
export type ProductWithVariantsResponse =
  components["schemas"]["ProductWithVariantsResponse"];
export type ProductsListResponse = components["schemas"]["ProductsListResponse"];
export type MovementReadItem = components["schemas"]["MovementReadItem"];
export type PaginatedMovementsResponse =
  components["schemas"]["PaginatedMovementsResponse"];
export type MovementDetail = components["schemas"]["MovementDetail"];
export type MovementResultResponse = components["schemas"]["MovementResultResponse"];
export type TransferResultResponse = components["schemas"]["TransferResultResponse"];
export type ReceiveRequest = components["schemas"]["ReceiveRequest"];
export type DeductRequest = components["schemas"]["DeductRequest"];
export type AdjustRequest = components["schemas"]["AdjustRequest"];
export type TransferRequest = components["schemas"]["TransferRequest"];
export type ReasonCode = components["schemas"]["ReasonCode"];
export type MovementType = components["schemas"]["MovementType"];

export const CSRF_HEADER_NAME = "X-Requested-With";
export const CSRF_HEADER_VALUE = "IMS";

export type ApiResult<T> =
  | {
      ok: true;
      status: number;
      data: T;
    }
  | {
      ok: false;
      status: number | null;
      code: string;
      message: string;
      details?: Record<string, unknown> | null;
    };

export type HealthReadyResult = ApiResult<ReadinessResponse>;

export interface ResolveApiOriginOptions {
  publicBaseUrl?: string;
  internalUrl?: string;
  isServer?: boolean;
}

const API_V1_SUFFIX_PATTERN = /\/api\/v1$/;
const TRAILING_SLASHES_PATTERN = /\/+$/;

let inMemoryAccessToken: string | null = null;
let inFlightRefreshPromise: Promise<ApiResult<AuthTokenResponse>> | null = null;
let sessionExpiredListener: (() => void) | null = null;

export function getAccessToken(): string | null {
  return inMemoryAccessToken;
}

export function setAccessToken(token: string | null): void {
  inMemoryAccessToken = token;
}

export function clearAccessToken(): void {
  inMemoryAccessToken = null;
}

export function setSessionExpiredListener(listener: (() => void) | null): void {
  sessionExpiredListener = listener;
}

export function createIdempotencyKey(): string {
  if (typeof globalThis.crypto !== "undefined" && typeof globalThis.crypto.randomUUID === "function") {
    return globalThis.crypto.randomUUID();
  }
  const randomHex = (len: number): string =>
    Array.from({ length: len }, () => Math.floor(Math.random() * 16).toString(16)).join("");
  return `${randomHex(8)}-${randomHex(4)}-4${randomHex(3)}-a${randomHex(3)}-${randomHex(12)}`;
}

function normalizeOrigin(rawUrl: string | undefined): string {
  if (!rawUrl) {
    return "";
  }

  const trimmed = rawUrl.trim().replace(TRAILING_SLASHES_PATTERN, "");
  if (!trimmed) {
    return "";
  }

  return trimmed.replace(API_V1_SUFFIX_PATTERN, "").replace(TRAILING_SLASHES_PATTERN, "");
}

export function resolveApiOrigin(options: ResolveApiOriginOptions = {}): string {
  const isServer = options.isServer ?? typeof window === "undefined";
  const internalUrl = options.internalUrl ?? process.env.API_INTERNAL_URL;
  const publicBaseUrl = options.publicBaseUrl ?? process.env.NEXT_PUBLIC_API_BASE_URL ?? "/api/v1";

  if (isServer && internalUrl) {
    return normalizeOrigin(internalUrl);
  }

  return normalizeOrigin(publicBaseUrl);
}

export function createApiClient(options: ClientOptions = {}): ApiClient {
  return createClient<paths>({
    baseUrl: options.baseUrl ?? resolveApiOrigin(),
    credentials: "include",
    ...options,
  });
}

export const apiClient: ApiClient = createApiClient();

function parseErrorResult<T>(status: number, error: unknown): ApiResult<T> {
  const errorPayload: Partial<ApiErrorResponse> | undefined =
    typeof error === "object" && error !== null ? (error as Partial<ApiErrorResponse>) : undefined;

  return {
    ok: false,
    status,
    code: typeof errorPayload?.code === "string" ? errorPayload.code : "API_ERROR",
    message:
      typeof errorPayload?.message === "string"
        ? errorPayload.message
        : `API responded with status ${status}.`,
    details:
      errorPayload && typeof errorPayload.details === "object" ? errorPayload.details : null,
  };
}

function networkErrorResult<T>(err: unknown): ApiResult<T> {
  const message = err instanceof Error ? err.message : "Unable to reach the backend API.";
  return {
    ok: false,
    status: null,
    code: "API_UNREACHABLE",
    message,
    details: null,
  };
}

function bearerHeaders(accessToken: string | null): Record<string, string> {
  if (!accessToken) {
    return {};
  }
  return { Authorization: `Bearer ${accessToken}` };
}

export async function fetchHealthReady(
  client: ApiClient = apiClient,
  signal?: AbortSignal,
): Promise<HealthReadyResult> {
  try {
    const result = await client.GET("/api/v1/health/ready", {
      cache: "no-store",
      signal,
    });
    const status = result.response.status;

    if (result.data) {
      return {
        ok: true,
        status,
        data: result.data,
      };
    }

    return parseErrorResult<ReadinessResponse>(status, result.error);
  } catch (err: unknown) {
    return networkErrorResult<ReadinessResponse>(err);
  }
}

export async function loginRequest(
  email: string,
  password: string,
  client: ApiClient = apiClient,
): Promise<ApiResult<AuthTokenResponse>> {
  try {
    const result = await client.POST("/api/v1/auth/login", {
      body: { email, password },
      cache: "no-store",
    });
    const status = result.response.status;
    if (result.data) {
      setAccessToken(result.data.access_token);
      return { ok: true, status, data: result.data };
    }
    return parseErrorResult<AuthTokenResponse>(status, result.error);
  } catch (err: unknown) {
    return networkErrorResult<AuthTokenResponse>(err);
  }
}

export async function refreshSessionRequest(
  client: ApiClient = apiClient,
): Promise<ApiResult<AuthTokenResponse>> {
  try {
    const result = await client.POST("/api/v1/auth/refresh", {
      headers: { [CSRF_HEADER_NAME]: CSRF_HEADER_VALUE },
      cache: "no-store",
    });
    const status = result.response.status;
    if (result.data) {
      setAccessToken(result.data.access_token);
      return { ok: true, status, data: result.data };
    }
    return parseErrorResult<AuthTokenResponse>(status, result.error);
  } catch (err: unknown) {
    return networkErrorResult<AuthTokenResponse>(err);
  }
}

export async function logoutRequest(
  client: ApiClient = apiClient,
): Promise<ApiResult<LogoutResponse>> {
  try {
    const result = await client.POST("/api/v1/auth/logout", {
      headers: { [CSRF_HEADER_NAME]: CSRF_HEADER_VALUE },
      cache: "no-store",
    });
    clearAccessToken();
    const status = result.response.status;
    if (result.data) {
      return { ok: true, status, data: result.data };
    }
    return parseErrorResult<LogoutResponse>(status, result.error);
  } catch (err: unknown) {
    clearAccessToken();
    return networkErrorResult<LogoutResponse>(err);
  }
}

export async function fetchCurrentUser(
  accessToken: string | null = getAccessToken(),
  client: ApiClient = apiClient,
): Promise<ApiResult<UserMeResponse>> {
  try {
    const result = await client.GET("/api/v1/auth/me", {
      headers: bearerHeaders(accessToken),
      cache: "no-store",
    });
    const status = result.response.status;
    if (result.data) {
      return { ok: true, status, data: result.data };
    }
    return parseErrorResult<UserMeResponse>(status, result.error);
  } catch (err: unknown) {
    return networkErrorResult<UserMeResponse>(err);
  }
}

export interface AutoRefreshOptions {
  client?: ApiClient;
  onSessionExpired?: () => void;
}

export async function withAutoRefresh<T>(
  executor: (accessToken: string | null) => Promise<ApiResult<T>>,
  options: AutoRefreshOptions = {},
): Promise<ApiResult<T>> {
  const client = options.client ?? apiClient;
  const firstAttempt = await executor(getAccessToken());
  if (firstAttempt.ok || firstAttempt.status !== 401) {
    return firstAttempt;
  }

  if (!inFlightRefreshPromise) {
    inFlightRefreshPromise = refreshSessionRequest(client).finally(() => {
      inFlightRefreshPromise = null;
    });
  }

  const refreshResult = await inFlightRefreshPromise;
  if (!refreshResult.ok) {
    clearAccessToken();
    const notify = options.onSessionExpired ?? sessionExpiredListener;
    if (notify) {
      notify();
    }
    return firstAttempt;
  }

  return executor(refreshResult.data.access_token);
}

export async function fetchLocations(
  accessToken: string | null = getAccessToken(),
  client: ApiClient = apiClient,
): Promise<ApiResult<LocationsListResponse>> {
  try {
    const result = await client.GET("/api/v1/locations", {
      headers: bearerHeaders(accessToken),
      cache: "no-store",
    });
    const status = result.response.status;
    if (result.data) {
      return { ok: true, status, data: result.data };
    }
    return parseErrorResult<LocationsListResponse>(status, result.error);
  } catch (err: unknown) {
    return networkErrorResult<LocationsListResponse>(err);
  }
}

export async function fetchProducts(
  options: { page?: number; pageSize?: number } = {},
  accessToken: string | null = getAccessToken(),
  client: ApiClient = apiClient,
): Promise<ApiResult<ProductsListResponse>> {
  try {
    const result = await client.GET("/api/v1/products", {
      params: {
        query: {
          page: options.page ?? 1,
          page_size: options.pageSize ?? 100,
        },
      },
      headers: bearerHeaders(accessToken),
      cache: "no-store",
    });
    const status = result.response.status;
    if (result.data) {
      return { ok: true, status, data: result.data };
    }
    return parseErrorResult<ProductsListResponse>(status, result.error);
  } catch (err: unknown) {
    return networkErrorResult<ProductsListResponse>(err);
  }
}

export async function fetchMovements(
  options: {
    page?: number;
    pageSize?: number;
    variantId?: string;
    locationId?: string;
  } = {},
  accessToken: string | null = getAccessToken(),
  client: ApiClient = apiClient,
): Promise<ApiResult<PaginatedMovementsResponse>> {
  try {
    const result = await client.GET("/api/v1/movements", {
      params: {
        query: {
          page: options.page ?? 1,
          page_size: options.pageSize ?? 20,
          variant_id: options.variantId,
          location_id: options.locationId,
        },
      },
      headers: bearerHeaders(accessToken),
      cache: "no-store",
    });
    const status = result.response.status;
    if (result.data) {
      return { ok: true, status, data: result.data };
    }
    return parseErrorResult<PaginatedMovementsResponse>(status, result.error);
  } catch (err: unknown) {
    return networkErrorResult<PaginatedMovementsResponse>(err);
  }
}

export async function submitReceive(
  payload: ReceiveRequest,
  idempotencyKey: string,
  accessToken: string | null = getAccessToken(),
  client: ApiClient = apiClient,
): Promise<ApiResult<MovementResultResponse>> {
  try {
    const result = await client.POST("/api/v1/movements/receive", {
      params: { header: { "Idempotency-Key": idempotencyKey } },
      headers: bearerHeaders(accessToken),
      body: payload,
      cache: "no-store",
    });
    const status = result.response.status;
    if (result.data) {
      return { ok: true, status, data: result.data };
    }
    return parseErrorResult<MovementResultResponse>(status, result.error);
  } catch (err: unknown) {
    return networkErrorResult<MovementResultResponse>(err);
  }
}

export async function submitDeduct(
  payload: DeductRequest,
  idempotencyKey: string,
  accessToken: string | null = getAccessToken(),
  client: ApiClient = apiClient,
): Promise<ApiResult<MovementResultResponse>> {
  try {
    const result = await client.POST("/api/v1/movements/deduct", {
      params: { header: { "Idempotency-Key": idempotencyKey } },
      headers: bearerHeaders(accessToken),
      body: payload,
      cache: "no-store",
    });
    const status = result.response.status;
    if (result.data) {
      return { ok: true, status, data: result.data };
    }
    return parseErrorResult<MovementResultResponse>(status, result.error);
  } catch (err: unknown) {
    return networkErrorResult<MovementResultResponse>(err);
  }
}

export async function submitAdjust(
  payload: AdjustRequest,
  idempotencyKey: string,
  accessToken: string | null = getAccessToken(),
  client: ApiClient = apiClient,
): Promise<ApiResult<MovementResultResponse>> {
  try {
    const result = await client.POST("/api/v1/movements/adjust", {
      params: { header: { "Idempotency-Key": idempotencyKey } },
      headers: bearerHeaders(accessToken),
      body: payload,
      cache: "no-store",
    });
    const status = result.response.status;
    if (result.data) {
      return { ok: true, status, data: result.data };
    }
    return parseErrorResult<MovementResultResponse>(status, result.error);
  } catch (err: unknown) {
    return networkErrorResult<MovementResultResponse>(err);
  }
}

export async function submitTransfer(
  payload: TransferRequest,
  idempotencyKey: string,
  accessToken: string | null = getAccessToken(),
  client: ApiClient = apiClient,
): Promise<ApiResult<TransferResultResponse>> {
  try {
    const result = await client.POST("/api/v1/movements/transfer", {
      params: { header: { "Idempotency-Key": idempotencyKey } },
      headers: bearerHeaders(accessToken),
      body: payload,
      cache: "no-store",
    });
    const status = result.response.status;
    if (result.data) {
      return { ok: true, status, data: result.data };
    }
    return parseErrorResult<TransferResultResponse>(status, result.error);
  } catch (err: unknown) {
    return networkErrorResult<TransferResultResponse>(err);
  }
}
