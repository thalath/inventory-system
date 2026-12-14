"use client";

import { useEffect, useMemo, useRef, useState, type FormEvent } from "react";

import { RequireAuth } from "@/components/app-shell";
import { MovementSelectorFields } from "@/components/movement-selector-fields";
import { RecentMovementsTable } from "@/components/recent-movements-table";
import { getLocationOnHand, useMovementOptions } from "@/hooks/use-movement-options";
import {
  createIdempotencyKey,
  submitReceive,
  withAutoRefresh,
  type MovementResultResponse,
} from "@/lib/api/client";
import { normalizeOptionalText } from "@/lib/movement-helpers";
import {
  calculateMwaPreview,
  displayCost,
  editableCost,
  resolveReceiveUnitCost,
} from "@/lib/mwa";
import { parsePositiveQuantity } from "@/lib/quantity";

interface ReceiveSuccessSummary {
  sku: string;
  locationLabel: string;
  quantity: number;
  receiptUnitCost: string;
  newOnHandQty: number;
  newMwaCost: string;
  movementId: string;
}

function ReceiveStockContent() {
  const { isLoading, isRefreshing, error: optionsError, locations, variants, refreshOptions } =
    useMovementOptions();

  const [locationId, setLocationId] = useState("");
  const [variantId, setVariantId] = useState("");
  const [quantityInput, setQuantityInput] = useState("1");
  const [unitCostInput, setUnitCostInput] = useState("");
  const [referenceId, setReferenceId] = useState("");
  const [notes, setNotes] = useState("");

  const [isSubmitting, setIsSubmitting] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [successSummary, setSuccessSummary] = useState<ReceiveSuccessSummary | null>(null);
  const [movementsRefreshKey, setMovementsRefreshKey] = useState(0);

  const pendingIdempotencyKeyRef = useRef<string | null>(null);
  const lastAutoFilledVariantRef = useRef<string>("");

  const effectiveLocationId = useMemo(() => {
    if (locationId && locations.some((loc) => loc.id === locationId)) {
      return locationId;
    }
    return locations[0]?.id ?? "";
  }, [locationId, locations]);

  const effectiveVariantId = useMemo(() => {
    if (variantId && variants.some((v) => v.id === variantId)) {
      return variantId;
    }
    return variants[0]?.id ?? "";
  }, [variantId, variants]);

  const selectedLocation = useMemo(
    () => locations.find((loc) => loc.id === effectiveLocationId),
    [locations, effectiveLocationId],
  );

  const selectedVariant = useMemo(
    () => variants.find((v) => v.id === effectiveVariantId),
    [variants, effectiveVariantId],
  );

  useEffect(() => {
    if (!selectedVariant) {
      return;
    }
    if (lastAutoFilledVariantRef.current !== selectedVariant.id) {
      lastAutoFilledVariantRef.current = selectedVariant.id;
      setUnitCostInput(editableCost(selectedVariant.unit_cost));
    }
  }, [selectedVariant]);

  const locationOnHand = getLocationOnHand(selectedVariant, effectiveLocationId);
  const parsedQty = parsePositiveQuantity(quantityInput);
  const resolvedUnitCost = selectedVariant
    ? resolveReceiveUnitCost(unitCostInput, selectedVariant.unit_cost)
    : null;

  const projectedMwaCost = useMemo(() => {
    if (!selectedVariant || parsedQty === null || resolvedUnitCost === null) {
      return null;
    }
    return calculateMwaPreview({
      currentTotalQty: selectedVariant.total_on_hand_qty,
      currentUnitCost: selectedVariant.unit_cost,
      receivedQty: parsedQty,
      receivedUnitCost: resolvedUnitCost,
    });
  }, [selectedVariant, parsedQty, resolvedUnitCost]);

  const invalidatePendingKey = () => {
    pendingIdempotencyKeyRef.current = null;
  };

  const handleLocationChange = (nextLocationId: string) => {
    invalidatePendingKey();
    setLocationId(nextLocationId);
    setFormError(null);
  };

  const handleVariantChange = (nextVariantId: string) => {
    invalidatePendingKey();
    setVariantId(nextVariantId);
    setFormError(null);
    const nextVariant = variants.find((v) => v.id === nextVariantId);
    if (nextVariant) {
      lastAutoFilledVariantRef.current = nextVariant.id;
      setUnitCostInput(editableCost(nextVariant.unit_cost));
    }
  };

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setFormError(null);

    if (!selectedLocation || !selectedVariant) {
      setFormError("Please select an active location and SKU variant.");
      return;
    }

    if (parsedQty === null) {
      setFormError("Enter a whole-number quantity greater than 0.");
      return;
    }

    if (resolvedUnitCost === null) {
      setFormError("Enter a valid non-negative unit cost with up to 4 decimal places.");
      return;
    }

    const idempotencyKey = pendingIdempotencyKeyRef.current ?? createIdempotencyKey();
    pendingIdempotencyKeyRef.current = idempotencyKey;
    setIsSubmitting(true);

    try {
      const result = await withAutoRefresh<MovementResultResponse>((token) =>
        submitReceive(
          {
            variant_id: selectedVariant.id,
            location_id: selectedLocation.id,
            quantity: parsedQty,
            unit_cost: resolvedUnitCost,
            reference_id: normalizeOptionalText(referenceId),
            notes: normalizeOptionalText(notes),
          },
          idempotencyKey,
          token,
        ),
      );

      if (!result.ok) {
        if (result.status !== null && result.status < 500) {
          pendingIdempotencyKeyRef.current = null;
        }
        setFormError(result.message);
        return;
      }

      pendingIdempotencyKeyRef.current = null;
      setSuccessSummary({
        sku: selectedVariant.sku,
        locationLabel: `${selectedLocation.code} — ${selectedLocation.name}`,
        quantity: parsedQty,
        receiptUnitCost: result.data.movement.unit_cost_snapshot,
        newOnHandQty: result.data.on_hand_qty,
        newMwaCost: result.data.unit_cost,
        movementId: result.data.movement.id,
      });

      setQuantityInput("1");
      setUnitCostInput(editableCost(result.data.unit_cost));
      setReferenceId("");
      setNotes("");
      setMovementsRefreshKey((prev) => prev + 1);
      await refreshOptions();
    } finally {
      setIsSubmitting(false);
    }
  };

  if (isLoading) {
    return (
      <div className="space-y-4">
        <div className="h-8 w-52 animate-pulse rounded bg-slate-200" />
        <div className="rounded-xl border border-border bg-background p-6 shadow-xs">
          <div className="h-24 animate-pulse rounded-lg bg-slate-100" />
          <div className="mt-4 h-36 animate-pulse rounded-lg bg-slate-100" />
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-foreground">Receive Stock</h1>
          <p className="mt-1 text-sm text-slate-600">
            Log incoming stock into a location and recalculate Moving Weighted Average (MWA) cost.
          </p>
        </div>
        {isRefreshing && (
          <span className="rounded-full border border-border bg-background px-3 py-1 text-xs font-medium text-slate-500">
            Refreshing balances...
          </span>
        )}
      </header>

      {optionsError && (
        <div
          role="alert"
          className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-danger"
        >
          <span>Failed to load locations or catalog options: {optionsError}</span>
          <button
            type="button"
            onClick={() => void refreshOptions()}
            className="rounded-lg border border-red-300 bg-white px-3 py-1.5 text-xs font-semibold text-danger hover:bg-red-50"
          >
            Retry
          </button>
        </div>
      )}

      {successSummary && (
        <div
          role="status"
          className="rounded-xl border border-emerald-200 bg-emerald-50 p-4 text-sm text-emerald-950"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="font-semibold text-success">
              Received +{successSummary.quantity} units of{" "}
              <span className="font-mono">{successSummary.sku}</span> into{" "}
              {successSummary.locationLabel}
            </p>
            <button
              type="button"
              onClick={() => setSuccessSummary(null)}
              className="text-xs font-medium text-emerald-800 underline hover:text-emerald-950"
            >
              Dismiss
            </button>
          </div>
          <dl className="mt-3 grid gap-3 sm:grid-cols-3">
            <div>
              <dt className="text-xs font-medium uppercase tracking-wide text-emerald-800">
                Receipt Unit Cost
              </dt>
              <dd className="mt-0.5 font-mono font-semibold">
                ${displayCost(successSummary.receiptUnitCost, 2)}{" "}
                <span className="text-xs font-normal text-emerald-800">
                  (${displayCost(successSummary.receiptUnitCost, 4)})
                </span>
              </dd>
            </div>
            <div>
              <dt className="text-xs font-medium uppercase tracking-wide text-emerald-800">
                Updated Location Balance
              </dt>
              <dd className="mt-0.5 font-mono font-semibold">
                {successSummary.newOnHandQty} units
              </dd>
            </div>
            <div>
              <dt className="text-xs font-medium uppercase tracking-wide text-emerald-800">
                New MWA Unit Cost
              </dt>
              <dd className="mt-0.5 font-mono font-semibold">
                ${displayCost(successSummary.newMwaCost, 2)}{" "}
                <span className="text-xs font-normal text-emerald-800">
                  (${displayCost(successSummary.newMwaCost, 4)})
                </span>
              </dd>
            </div>
          </dl>
        </div>
      )}

      {!optionsError && (locations.length === 0 || variants.length === 0) ? (
        <section className="rounded-xl border border-border bg-background p-6 text-sm text-slate-600 shadow-xs">
          <p className="font-medium text-foreground">No active locations or SKU variants found.</p>
          <p className="mt-1">
            Add active locations and catalog variants (or run the dev seed script) before receiving
            inventory.
          </p>
        </section>
      ) : (
        <form
          onSubmit={handleSubmit}
          className="space-y-6 rounded-xl border border-border bg-background p-6 shadow-xs"
        >
          <MovementSelectorFields
            locations={locations}
            variants={variants}
            locationId={effectiveLocationId}
            variantId={effectiveVariantId}
            locationLabel="Destination Location"
            disabled={isSubmitting}
            onLocationChange={handleLocationChange}
            onVariantChange={handleVariantChange}
          />

          <div className="grid gap-4 sm:grid-cols-2">
            <div>
              <label
                htmlFor="receive-quantity"
                className="block text-sm font-medium text-slate-700"
              >
                Quantity to Receive
              </label>
              <input
                id="receive-quantity"
                name="quantity"
                type="number"
                inputMode="numeric"
                min={1}
                step={1}
                required
                disabled={isSubmitting}
                value={quantityInput}
                onChange={(event) => {
                  invalidatePendingKey();
                  setQuantityInput(event.target.value);
                  setFormError(null);
                }}
                placeholder="e.g. 10"
                className="mt-1.5 block w-full rounded-lg border border-border bg-background px-3 py-2 font-mono text-sm text-foreground placeholder:text-slate-400 focus:border-primary focus:outline-none disabled:opacity-60"
              />
            </div>

            <div>
              <label
                htmlFor="receive-unit-cost"
                className="block text-sm font-medium text-slate-700"
              >
                Receipt Unit Cost ($)
              </label>
              <input
                id="receive-unit-cost"
                name="unit_cost"
                type="text"
                inputMode="decimal"
                disabled={isSubmitting}
                value={unitCostInput}
                onChange={(event) => {
                  invalidatePendingKey();
                  setUnitCostInput(event.target.value);
                  setFormError(null);
                }}
                placeholder={
                  selectedVariant ? editableCost(selectedVariant.unit_cost) : "e.g. 14.00"
                }
                className="mt-1.5 block w-full rounded-lg border border-border bg-background px-3 py-2 font-mono text-sm text-foreground placeholder:text-slate-400 focus:border-primary focus:outline-none disabled:opacity-60"
              />
              {selectedVariant && (
                <p className="mt-1 text-xs text-slate-500">
                  Defaults to current variant cost (${displayCost(selectedVariant.unit_cost, 2)}) if
                  left blank. Up to 4 decimal places.
                </p>
              )}
            </div>
          </div>

          {/* Live Projected MWA Preview */}
          {selectedVariant && (
            <section
              aria-label="Projected MWA Cost Preview"
              className="rounded-lg border border-sky-200 bg-sky-50/70 p-4"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 className="text-xs font-semibold uppercase tracking-wide text-sky-900">
                  Live Projected Outcome
                </h2>
                <span className="text-xs text-sky-800">
                  Preview mirrors backend MWA (ROUND_HALF_UP, 4 dp)
                </span>
              </div>

              {parsedQty !== null && projectedMwaCost !== null ? (
                <>
                  <dl className="mt-3 grid gap-3 sm:grid-cols-3">
                    <div>
                      <dt className="text-xs font-medium text-slate-600">
                        {selectedLocation ? selectedLocation.code : "Location"} Balance
                      </dt>
                      <dd className="mt-1 font-mono text-sm font-semibold text-foreground">
                        {locationOnHand} →{" "}
                        <span className="text-success">{locationOnHand + parsedQty}</span>{" "}
                        <span className="text-xs font-normal text-slate-500">(+{parsedQty})</span>
                      </dd>
                    </div>
                    <div>
                      <dt className="text-xs font-medium text-slate-600">Total Stock</dt>
                      <dd className="mt-1 font-mono text-sm font-semibold text-foreground">
                        {selectedVariant.total_on_hand_qty} →{" "}
                        <span className="text-success">
                          {selectedVariant.total_on_hand_qty + parsedQty}
                        </span>
                      </dd>
                    </div>
                    <div>
                      <dt className="text-xs font-medium text-slate-600">Projected MWA Cost</dt>
                      <dd className="mt-1 font-mono text-sm font-semibold text-foreground">
                        ${displayCost(selectedVariant.unit_cost, 2)} →{" "}
                        <span className="text-sky-900">${displayCost(projectedMwaCost, 2)}</span>{" "}
                        <span className="text-xs font-normal text-slate-500">
                          (${projectedMwaCost})
                        </span>
                      </dd>
                    </div>
                  </dl>
                  {selectedVariant.total_on_hand_qty <= 0 && (
                    <p className="mt-2.5 text-xs text-sky-900">
                      Global on-hand is {selectedVariant.total_on_hand_qty} (≤ 0); MWA cost resets
                      to the receipt unit cost.
                    </p>
                  )}
                </>
              ) : (
                <p className="mt-2 text-xs text-slate-600">
                  Enter a positive whole-number quantity and a non-negative unit cost (max 4 decimal
                  places) to preview the projected balance and MWA cost.
                </p>
              )}
            </section>
          )}

          <div className="grid gap-4 sm:grid-cols-2">
            <div>
              <label
                htmlFor="receive-reference"
                className="block text-sm font-medium text-slate-700"
              >
                Reference ID <span className="font-normal text-slate-400">(optional)</span>
              </label>
              <input
                id="receive-reference"
                name="reference_id"
                type="text"
                maxLength={128}
                disabled={isSubmitting}
                value={referenceId}
                onChange={(event) => {
                  invalidatePendingKey();
                  setReferenceId(event.target.value);
                  setFormError(null);
                }}
                placeholder="e.g. PO-2026-001 or Invoice #"
                className="mt-1.5 block w-full rounded-lg border border-border bg-background px-3 py-2 text-sm text-foreground placeholder:text-slate-400 focus:border-primary focus:outline-none disabled:opacity-60"
              />
            </div>

            <div>
              <label htmlFor="receive-notes" className="block text-sm font-medium text-slate-700">
                Notes <span className="font-normal text-slate-400">(optional)</span>
              </label>
              <input
                id="receive-notes"
                name="notes"
                type="text"
                maxLength={1000}
                disabled={isSubmitting}
                value={notes}
                onChange={(event) => {
                  invalidatePendingKey();
                  setNotes(event.target.value);
                  setFormError(null);
                }}
                placeholder="e.g. Supplier delivery checked in at dock"
                className="mt-1.5 block w-full rounded-lg border border-border bg-background px-3 py-2 text-sm text-foreground placeholder:text-slate-400 focus:border-primary focus:outline-none disabled:opacity-60"
              />
            </div>
          </div>

          {formError && (
            <div
              role="alert"
              className="rounded-lg border border-red-200 bg-red-50 px-3.5 py-2.5 text-sm text-danger"
            >
              {formError}
            </div>
          )}

          <div className="flex items-center justify-end gap-3 border-t border-border pt-4">
            <button
              type="submit"
              disabled={isSubmitting || !selectedLocation || !selectedVariant}
              className="rounded-lg bg-primary px-5 py-2.5 text-sm font-semibold text-primary-foreground transition-opacity hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-50"
            >
              {isSubmitting ? "Receiving Stock..." : "Commit Receipt"}
            </button>
          </div>
        </form>
      )}

      <RecentMovementsTable refreshTrigger={movementsRefreshKey} />
    </div>
  );
}

export default function ReceiveStockPage() {
  return (
    <RequireAuth>
      <ReceiveStockContent />
    </RequireAuth>
  );
}
