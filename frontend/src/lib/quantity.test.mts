import assert from "node:assert/strict";
import test from "node:test";

import {
  MAX_MOVEMENT_QUANTITY,
  MIN_MOVEMENT_DELTA,
  parsePositiveQuantity,
  parseSignedNonZeroDelta,
} from "./quantity.ts";

test("parsePositiveQuantity accepts positive whole numbers", () => {
  assert.equal(parsePositiveQuantity("1"), 1);
  assert.equal(parsePositiveQuantity(" 25 "), 25);
  assert.equal(parsePositiveQuantity(String(MAX_MOVEMENT_QUANTITY)), MAX_MOVEMENT_QUANTITY);
});

test("parsePositiveQuantity rejects zero, negatives, decimals, and overflow", () => {
  assert.equal(parsePositiveQuantity(""), null);
  assert.equal(parsePositiveQuantity("0"), null);
  assert.equal(parsePositiveQuantity("-3"), null);
  assert.equal(parsePositiveQuantity("1.5"), null);
  assert.equal(parsePositiveQuantity("1e3"), null);
  assert.equal(parsePositiveQuantity("abc"), null);
  assert.equal(parsePositiveQuantity(String(MAX_MOVEMENT_QUANTITY + 1)), null);
});

test("parseSignedNonZeroDelta accepts positive and negative whole integers", () => {
  assert.equal(parseSignedNonZeroDelta("5"), 5);
  assert.equal(parseSignedNonZeroDelta("+12"), 12);
  assert.equal(parseSignedNonZeroDelta(" -7 "), -7);
  assert.equal(parseSignedNonZeroDelta(String(MAX_MOVEMENT_QUANTITY)), MAX_MOVEMENT_QUANTITY);
  assert.equal(parseSignedNonZeroDelta(String(MIN_MOVEMENT_DELTA)), MIN_MOVEMENT_DELTA);
});

test("parseSignedNonZeroDelta rejects zero, blanks, decimals, and out-of-range values", () => {
  assert.equal(parseSignedNonZeroDelta(""), null);
  assert.equal(parseSignedNonZeroDelta("   "), null);
  assert.equal(parseSignedNonZeroDelta("0"), null);
  assert.equal(parseSignedNonZeroDelta("+0"), null);
  assert.equal(parseSignedNonZeroDelta("-0"), null);
  assert.equal(parseSignedNonZeroDelta("-"), null);
  assert.equal(parseSignedNonZeroDelta("+"), null);
  assert.equal(parseSignedNonZeroDelta("1.5"), null);
  assert.equal(parseSignedNonZeroDelta("-2.5"), null);
  assert.equal(parseSignedNonZeroDelta("1e3"), null);
  assert.equal(parseSignedNonZeroDelta("abc"), null);
  assert.equal(parseSignedNonZeroDelta(String(MAX_MOVEMENT_QUANTITY + 1)), null);
  assert.equal(parseSignedNonZeroDelta(String(MIN_MOVEMENT_DELTA - 1)), null);
});
