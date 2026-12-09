import createClient, { type Client, type ClientOptions } from "openapi-fetch";

import type { components, paths } from "./schema";

export type ApiClient = Client<paths>;
export type LivenessResponse = components["schemas"]["LivenessResponse"];
export type ReadinessResponse = components["schemas"]["ReadinessResponse"];
export type ApiErrorResponse = components["schemas"]["ErrorResponse"];

export type HealthReadyResult =
  | {
      ok: true;
      status: number;
      data: ReadinessResponse;
    }
  | {
      ok: false;
      status: number | null;
      code: string;
      message: string;
    };

export interface ResolveApiOriginOptions {
  publicBaseUrl?: string;
  internalUrl?: string;
  isServer?: boolean;
}

const API_V1_SUFFIX_PATTERN = /\/api\/v1$/;
const TRAILING_SLASHES_PATTERN = /\/+$/;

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
    ...options,
  });
}

export const apiClient: ApiClient = createApiClient();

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

    const errorPayload: Partial<ApiErrorResponse> | undefined =
      typeof result.error === "object" && result.error !== null ? result.error : undefined;

    return {
      ok: false,
      status,
      code: errorPayload?.code ?? "API_ERROR",
      message: errorPayload?.message ?? `API responded with status ${status}.`,
    };
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : "Unable to reach the backend API.";
    return {
      ok: false,
      status: null,
      code: "API_UNREACHABLE",
      message,
    };
  }
}
