import assert from "node:assert/strict";
import test from "node:test";

import {
  calculateMwaPreview,
  displayCost,
  editableCost,
  formatCost,
  parseCost,
  resolveReceiveUnitCost,
} from "./mwa.ts";

test("parseCost accepts API decimal strings and user input, rejecting invalid values", () => {
  assert.equal(parseCost("10.0000"), 100000n);
  assert.equal(parseCost("14"), 140000n);
  assert.equal(parseCost("8.5"), 85000n);
  assert.equal(parseCost(" 0.0001 "), 1n);
  assert.equal(parseCost("0"), 0n);
  assert.equal(parseCost(".5"), 5000n);

  assert.equal(parseCost(""), null);
  assert.equal(parseCost("abc"), null);
  assert.equal(parseCost("-1.00"), null);
  assert.equal(parseCost("1.23456"), null);
  assert.equal(parseCost("1e3"), null);
});

test("formatCost renders 4 and 2 decimal places", () => {
  assert.equal(formatCost(120000n), "12.0000");
  assert.equal(formatCost(106667n), "10.6667");
  assert.equal(formatCost(1n), "0.0001");
  assert.equal(formatCost(120000n, 2), "12.00");
  assert.equal(formatCost(106667n, 2), "10.67");
  assert.equal(formatCost(5n, 2), "0.00");
});

test("displayCost and editableCost format API values without losing precision", () => {
  assert.equal(displayCost("12.0000"), "12.00");
  assert.equal(displayCost("10.6667"), "10.67");
  assert.equal(displayCost("10.6667", 4), "10.6667");
  assert.equal(displayCost("garbage"), "garbage");

  assert.equal(editableCost("10.0000"), "10.00");
  assert.equal(editableCost("10.6670"), "10.667");
  assert.equal(editableCost("10.6667"), "10.6667");
  assert.equal(editableCost("0.0000"), "0.00");
});

test("calculateMwaPreview matches the M1 demo: 10 @ $10 then 10 @ $14 = $12.0000", () => {
  assert.equal(
    calculateMwaPreview({
      currentTotalQty: 10,
      currentUnitCost: "10.0000",
      receivedQty: 10,
      receivedUnitCost: "14.00",
    }),
    "12.0000",
  );
});

test("calculateMwaPreview resets to receipt cost when current quantity is zero or negative", () => {
  assert.equal(
    calculateMwaPreview({
      currentTotalQty: 0,
      currentUnitCost: "99.0000",
      receivedQty: 5,
      receivedUnitCost: "14.25",
    }),
    "14.2500",
  );
  assert.equal(
    calculateMwaPreview({
      currentTotalQty: -4,
      currentUnitCost: "10.0000",
      receivedQty: 5,
      receivedUnitCost: "15.5",
    }),
    "15.5000",
  );
});

test("calculateMwaPreview rounds HALF_UP to 4 decimal places like the backend", () => {
  // (1 * 10 + 2 * 11) / 3 = 10.66666... -> 10.6667
  assert.equal(
    calculateMwaPreview({
      currentTotalQty: 1,
      currentUnitCost: "10.0000",
      receivedQty: 2,
      receivedUnitCost: "11.0000",
    }),
    "10.6667",
  );
  // (1 * 0 + 1 * 0.0001) / 2 = 0.00005 -> 0.0001
  assert.equal(
    calculateMwaPreview({
      currentTotalQty: 1,
      currentUnitCost: "0.0000",
      receivedQty: 1,
      receivedUnitCost: "0.0001",
    }),
    "0.0001",
  );
});

test("calculateMwaPreview allows zero-cost receipts", () => {
  assert.equal(
    calculateMwaPreview({
      currentTotalQty: 10,
      currentUnitCost: "10.0000",
      receivedQty: 10,
      receivedUnitCost: "0",
    }),
    "5.0000",
  );
});

test("calculateMwaPreview returns null for invalid inputs", () => {
  assert.equal(
    calculateMwaPreview({
      currentTotalQty: 5,
      currentUnitCost: "10.0000",
      receivedQty: 0,
      receivedUnitCost: "10.00",
    }),
    null,
  );
  assert.equal(
    calculateMwaPreview({
      currentTotalQty: 5,
      currentUnitCost: "10.0000",
      receivedQty: 1.5,
      receivedUnitCost: "10.00",
    }),
    null,
  );
  assert.equal(
    calculateMwaPreview({
      currentTotalQty: 5,
      currentUnitCost: "10.0000",
      receivedQty: 5,
      receivedUnitCost: "-1",
    }),
    null,
  );
  assert.equal(
    calculateMwaPreview({
      currentTotalQty: 5,
      currentUnitCost: "not-a-number",
      receivedQty: 5,
      receivedUnitCost: "10.00",
    }),
    null,
  );
});

test("resolveReceiveUnitCost normalizes explicit input and falls back to variant cost when blank", () => {
  assert.equal(resolveReceiveUnitCost("14", "10.0000"), "14.0000");
  assert.equal(resolveReceiveUnitCost(" 0 ", "10.0000"), "0.0000");
  assert.equal(resolveReceiveUnitCost("", "10.0000"), "10.0000");
  assert.equal(resolveReceiveUnitCost("   ", "12.5"), "12.5000");
  assert.equal(resolveReceiveUnitCost("-1", "10.0000"), null);
  assert.equal(resolveReceiveUnitCost("1.23456", "10.0000"), null);
  assert.equal(resolveReceiveUnitCost("", "invalid"), null);
});
