import assert from "node:assert/strict";
import test from "node:test";

import {
  REASON_CODE_OPTIONS,
  extractNegativeStockContext,
  formatMovementTypeLabel,
  formatReasonCode,
  formatSignedDelta,
  isNegativeOverrideForbiddenError,
  isNegativeStockBlockedError,
  normalizeOptionalText,
  pickDistinctLocationId,
} from "./movement-helpers.ts";

test("normalizeOptionalText trims whitespace and maps empty strings to null", () => {
  assert.equal(normalizeOptionalText(""), null);
  assert.equal(normalizeOptionalText("   \t\n  "), null);
  assert.equal(normalizeOptionalText("  PO-2026-001  "), "PO-2026-001");
  assert.equal(normalizeOptionalText("Delivered at dock 2"), "Delivered at dock 2");
});

test("isNegativeStockBlockedError and isNegativeOverrideForbiddenError identify API error codes", () => {
  assert.equal(
    isNegativeStockBlockedError({ status: 409, code: "NEGATIVE_STOCK_BLOCKED" }),
    true,
  );
  assert.equal(
    isNegativeStockBlockedError({ status: 409, code: "IDEMPOTENCY_CONFLICT" }),
    false,
  );
  assert.equal(
    isNegativeStockBlockedError({ status: 400, code: "NEGATIVE_STOCK_BLOCKED" }),
    false,
  );

  assert.equal(
    isNegativeOverrideForbiddenError({ status: 403, code: "NEGATIVE_OVERRIDE_FORBIDDEN" }),
    true,
  );
  assert.equal(
    isNegativeOverrideForbiddenError({ status: 403, code: "FORBIDDEN" }),
    false,
  );
});

test("extractNegativeStockContext reads server details on 409 NEGATIVE_STOCK_BLOCKED", () => {
  const ctx = extractNegativeStockContext(
    {
      status: 409,
      code: "NEGATIVE_STOCK_BLOCKED",
      details: { on_hand_qty: 2, requested_delta: -5 },
    },
    {
      sku: "WIDGET-RED",
      locationName: "Main Warehouse",
      onHandQty: 10,
      requestedDelta: -5,
    },
  );

  assert.deepEqual(ctx, {
    sku: "WIDGET-RED",
    locationName: "Main Warehouse",
    onHandQty: 2,
    requestedDelta: -5,
  });
});

test("extractNegativeStockContext falls back to local values when server details are missing or invalid", () => {
  const ctx = extractNegativeStockContext(
    {
      status: 409,
      code: "NEGATIVE_STOCK_BLOCKED",
      details: { on_hand_qty: "not-a-number", requested_delta: null },
    },
    {
      sku: "WIDGET-BLUE",
      locationName: "Storefront",
      onHandQty: 3,
      requestedDelta: -7,
    },
  );

  assert.deepEqual(ctx, {
    sku: "WIDGET-BLUE",
    locationName: "Storefront",
    onHandQty: 3,
    requestedDelta: -7,
  });
});

test("extractNegativeStockContext returns null for non-negative-stock errors", () => {
  assert.equal(
    extractNegativeStockContext(
      {
        status: 400,
        code: "VARIANT_ARCHIVED",
        details: null,
      },
      {
        sku: "WIDGET-RED",
        locationName: "Main Warehouse",
        onHandQty: 0,
        requestedDelta: -1,
      },
    ),
    null,
  );
});

test("REASON_CODE_OPTIONS covers all 5 adjustment reason codes with human-readable labels", () => {
  const values = REASON_CODE_OPTIONS.map((option) => option.value);
  assert.deepEqual(values, [
    "DAMAGED",
    "LOST_SHRINKAGE",
    "FOUND",
    "DATA_CORRECTION",
    "WRITE_OFF",
  ]);
  assert.equal(formatReasonCode("DAMAGED"), "Damaged");
  assert.equal(formatReasonCode("LOST_SHRINKAGE"), "Lost / Shrinkage");
  assert.equal(formatReasonCode("FOUND"), "Found");
  assert.equal(formatReasonCode("DATA_CORRECTION"), "Data Correction");
  assert.equal(formatReasonCode("WRITE_OFF"), "Write-Off");
});

test("formatSignedDelta prefixes positive values with + and keeps negative sign", () => {
  assert.equal(formatSignedDelta(10), "+10");
  assert.equal(formatSignedDelta(-5), "-5");
  assert.equal(formatSignedDelta(0), "0");
});

test("formatMovementTypeLabel returns readable badges for all ledger movement types", () => {
  assert.equal(formatMovementTypeLabel("RECEIVE"), "Receive");
  assert.equal(formatMovementTypeLabel("DEDUCT"), "Deduct");
  assert.equal(formatMovementTypeLabel("ADJUST"), "Adjust");
  assert.equal(formatMovementTypeLabel("TRANSFER_OUT"), "Transfer Out");
  assert.equal(formatMovementTypeLabel("TRANSFER_IN"), "Transfer In");
});

test("pickDistinctLocationId keeps valid distinct selection or falls back to another location", () => {
  const locations = [{ id: "loc-1" }, { id: "loc-2" }, { id: "loc-3" }];

  assert.equal(pickDistinctLocationId(locations, "loc-1", "loc-3"), "loc-3");
  assert.equal(pickDistinctLocationId(locations, "loc-1", "loc-1"), "loc-2");
  assert.equal(pickDistinctLocationId(locations, "loc-1", "missing"), "loc-2");
  assert.equal(pickDistinctLocationId([{ id: "loc-1" }], "loc-1", "loc-1"), "");
  assert.equal(pickDistinctLocationId([], "loc-1", ""), "");
});
