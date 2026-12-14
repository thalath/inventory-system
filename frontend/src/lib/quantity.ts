/** Upper bound matching the PostgreSQL INTEGER columns used for stock quantities. */
export const MAX_MOVEMENT_QUANTITY = 2_147_483_647;

/** Lower bound matching the PostgreSQL INTEGER columns used for signed adjustment deltas. */
export const MIN_MOVEMENT_DELTA = -2_147_483_648;

const WHOLE_NUMBER_PATTERN = /^\d+$/;
const SIGNED_INTEGER_PATTERN = /^[+-]?\d+$/;

/** Parses a strictly positive whole-number quantity from user input, or returns null. */
export function parsePositiveQuantity(raw: string): number | null {
  const trimmed = raw.trim();
  if (!WHOLE_NUMBER_PATTERN.test(trimmed)) {
    return null;
  }
  const value = Number(trimmed);
  if (!Number.isSafeInteger(value) || value <= 0 || value > MAX_MOVEMENT_QUANTITY) {
    return null;
  }
  return value;
}

/** Parses a non-zero signed whole-number adjustment delta, or returns null. */
export function parseSignedNonZeroDelta(raw: string): number | null {
  const trimmed = raw.trim();
  if (!SIGNED_INTEGER_PATTERN.test(trimmed)) {
    return null;
  }
  const value = Number(trimmed);
  if (
    !Number.isSafeInteger(value) ||
    value === 0 ||
    value < MIN_MOVEMENT_DELTA ||
    value > MAX_MOVEMENT_QUANTITY
  ) {
    return null;
  }
  return value;
}
