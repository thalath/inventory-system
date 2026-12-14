import type { MovementType, ReasonCode } from "./api/client";

export interface MovementApiErrorShape {
  status: number | null;
  code: string;
  details?: Record<string, unknown> | null;
}

export interface NegativeStockFallback {
  sku: string;
  locationName: string;
  onHandQty: number;
  requestedDelta: number;
}

export interface NegativeStockDetails {
  sku: string;
  locationName: string;
  onHandQty: number;
  requestedDelta: number;
}

export interface ReasonCodeOption {
  value: ReasonCode;
  label: string;
}

export const REASON_CODE_OPTIONS: readonly ReasonCodeOption[] = [
  { value: "DAMAGED", label: "Damaged" },
  { value: "LOST_SHRINKAGE", label: "Lost / Shrinkage" },
  { value: "FOUND", label: "Found" },
  { value: "DATA_CORRECTION", label: "Data Correction" },
  { value: "WRITE_OFF", label: "Write-Off" },
];

const REASON_CODE_LABELS: Record<ReasonCode, string> = {
  DAMAGED: "Damaged",
  LOST_SHRINKAGE: "Lost / Shrinkage",
  FOUND: "Found",
  DATA_CORRECTION: "Data Correction",
  WRITE_OFF: "Write-Off",
};

const MOVEMENT_TYPE_LABELS: Record<MovementType, string> = {
  RECEIVE: "Receive",
  DEDUCT: "Deduct",
  ADJUST: "Adjust",
  TRANSFER_OUT: "Transfer Out",
  TRANSFER_IN: "Transfer In",
};

export function formatReasonCode(reasonCode: ReasonCode): string {
  return REASON_CODE_LABELS[reasonCode];
}

export function formatMovementTypeLabel(movementType: MovementType): string {
  return MOVEMENT_TYPE_LABELS[movementType];
}

export function formatSignedDelta(delta: number): string {
  if (delta > 0) {
    return `+${delta}`;
  }
  return String(delta);
}

export function pickDistinctLocationId<T extends { id: string }>(
  locations: readonly T[],
  excludeLocationId: string,
  currentLocationId: string,
): string {
  if (
    currentLocationId &&
    currentLocationId !== excludeLocationId &&
    locations.some((loc) => loc.id === currentLocationId)
  ) {
    return currentLocationId;
  }
  return locations.find((loc) => loc.id !== excludeLocationId)?.id ?? "";
}

export function normalizeOptionalText(raw: string): string | null {
  const trimmed = raw.trim();
  return trimmed.length > 0 ? trimmed : null;
}

export function isNegativeStockBlockedError(error: MovementApiErrorShape): boolean {
  return error.status === 409 && error.code === "NEGATIVE_STOCK_BLOCKED";
}

export function isNegativeOverrideForbiddenError(error: MovementApiErrorShape): boolean {
  return error.status === 403 && error.code === "NEGATIVE_OVERRIDE_FORBIDDEN";
}

function readIntegerDetail(
  details: Record<string, unknown> | null | undefined,
  key: string,
  fallback: number,
): number {
  const value = details?.[key];
  return typeof value === "number" && Number.isInteger(value) ? value : fallback;
}

export function extractNegativeStockContext(
  error: MovementApiErrorShape,
  fallback: NegativeStockFallback,
): NegativeStockDetails | null {
  if (!isNegativeStockBlockedError(error)) {
    return null;
  }

  return {
    sku: fallback.sku,
    locationName: fallback.locationName,
    onHandQty: readIntegerDetail(error.details, "on_hand_qty", fallback.onHandQty),
    requestedDelta: readIntegerDetail(error.details, "requested_delta", fallback.requestedDelta),
  };
}
