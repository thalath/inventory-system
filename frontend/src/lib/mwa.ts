/**
 * Client-side Moving Weighted Average (MWA) preview.
 *
 * Mirrors backend `app/services/mwa.py` exactly: costs are fixed-point with 4 decimal
 * places (NUMERIC(12,4)) and rounded ROUND_HALF_UP. All arithmetic uses BigInt in units
 * of 1/10,000 so the preview never drifts from the server through float rounding.
 * The server response remains the source of truth; this is for live UI feedback only.
 */

const COST_SCALE_DIGITS = 4;
const COST_SCALE = 10_000n;
const COST_PATTERN = /^(\d*)(?:\.(\d{0,4}))?$/;

/** Parses a non-negative decimal string (max 4 dp) into ten-thousandths, or null if invalid. */
export function parseCost(raw: string): bigint | null {
  const trimmed = raw.trim();
  const match = COST_PATTERN.exec(trimmed);
  if (!match) {
    return null;
  }

  const wholePart = match[1] ?? "";
  const fractionPart = match[2] ?? "";
  if (wholePart === "" && fractionPart === "") {
    return null;
  }

  const whole = BigInt(wholePart === "" ? "0" : wholePart);
  const fraction = BigInt(fractionPart.padEnd(COST_SCALE_DIGITS, "0"));
  return whole * COST_SCALE + fraction;
}

function divideHalfUp(numerator: bigint, denominator: bigint): bigint {
  // Valid for non-negative operands, which is all MWA ever deals with.
  return (numerator * 2n + denominator) / (denominator * 2n);
}

/** Formats ten-thousandths as a fixed decimal string, rounding HALF_UP to `decimals` places. */
export function formatCost(units: bigint, decimals: 0 | 1 | 2 | 3 | 4 = 4): string {
  const dropFactor = 10n ** BigInt(COST_SCALE_DIGITS - decimals);
  const rounded = dropFactor === 1n ? units : divideHalfUp(units, dropFactor);
  const scale = 10n ** BigInt(decimals);

  const whole = rounded / scale;
  if (decimals === 0) {
    return whole.toString();
  }
  const fraction = (rounded % scale).toString().padStart(decimals, "0");
  return `${whole.toString()}.${fraction}`;
}

/** Formats an API decimal string for display (default 2 dp); returns the raw value if unparseable. */
export function displayCost(value: string, decimals: 2 | 4 = 2): string {
  const units = parseCost(value);
  return units === null ? value : formatCost(units, decimals);
}

/**
 * Formats an API decimal string for an editable input without losing precision:
 * keeps at least 2 dp and trims only trailing zeros ("10.0000" -> "10.00", "10.6667" stays).
 */
export function editableCost(value: string): string {
  const units = parseCost(value);
  if (units === null) {
    return value;
  }
  return formatCost(units, 4).replace(/(\.\d{2}\d*?)0+$/, "$1");
}

/**
 * Resolves a receive unit cost input to a normalized 4dp decimal string.
 * Blank input falls back to the variant's current unit_cost; invalid input returns null.
 */
export function resolveReceiveUnitCost(rawInput: string, fallbackUnitCost: string): string | null {
  const candidate = rawInput.trim() === "" ? fallbackUnitCost : rawInput;
  const units = parseCost(candidate);
  return units === null ? null : formatCost(units, 4);
}

export interface MwaPreviewInput {
  /** Total on-hand across ALL locations before the receipt (may be negative). */
  currentTotalQty: number;
  /** Current weighted average unit cost as returned by the API (e.g. "10.0000"). */
  currentUnitCost: string;
  receivedQty: number;
  receivedUnitCost: string;
}

/** Returns the projected MWA unit cost formatted to 4 dp, or null if inputs are invalid. */
export function calculateMwaPreview(input: MwaPreviewInput): string | null {
  if (!Number.isInteger(input.currentTotalQty)) {
    return null;
  }
  if (!Number.isInteger(input.receivedQty) || input.receivedQty <= 0) {
    return null;
  }

  const currentCost = parseCost(input.currentUnitCost);
  const receiptCost = parseCost(input.receivedUnitCost);
  if (currentCost === null || receiptCost === null) {
    return null;
  }

  const currentQty = BigInt(Math.max(0, input.currentTotalQty));
  if (currentQty === 0n) {
    return formatCost(receiptCost);
  }

  const receivedQty = BigInt(input.receivedQty);
  const totalValue = currentQty * currentCost + receivedQty * receiptCost;
  return formatCost(divideHalfUp(totalValue, currentQty + receivedQty));
}
