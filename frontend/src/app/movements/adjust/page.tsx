"use client";

import { useMemo, useRef, useState, type FormEvent } from "react";

import { RequireAuth } from "@/components/app-shell";
import { MovementSelectorFields } from "@/components/movement-selector-fields";
import {
  NegativeStockOverrideModal,
  type NegativeStockOverrideContext,
} from "@/components/negative-stock-override-modal";
import { RecentMovementsTable } from "@/components/recent-movements-table";
import { getLocationOnHand, useMovementOptions } from "@/hooks/use-movement-options";
import {
  createIdempotencyKey,
  submitAdjust,
  withAutoRefresh,
  type MovementResultResponse,
  type ReasonCode,
} from "@/lib/api/client";
import {
  REASON_CODE_OPTIONS,
  extractNegativeStockContext,
  formatReasonCode,
  formatSignedDelta,
} from "@/lib/movement-helpers";
import { displayCost } from "@/lib/mwa";
import { parseSignedNonZeroDelta } from "@/lib/quantity";

interface AdjustSuccessSummary {
  sku: string;
  locationLabel: string;
  quantityDelta: number;
  reasonCode: ReasonCode;
  notes: string;
  newOnHandQty: number;
  unitCostSnapshot: string;
  isNegativeOverride: boolean;
  overrideReason: string | null;
  movementId: string;
}

interface PendingAdjustOverride {
  context: NegativeStockOverrideContext;
  variantId: string;
  locationId: string;
  locationLabel: string;
  quantityDelta: number;
  reasonCode: ReasonCode;
  notes: string;
}

function AdjustStockContent() {
  const { isLoading, isRefreshing, error: optionsError, locations, variants, refreshOptions } =
    useMovementOptions();

  const [locationId, setLocationId] = useState("");
  const [variantId, setVariantId] = useState("");
  const [deltaInput, setDeltaInput] = useState("");
  const [reasonCode, setReasonCode] = useState<ReasonCode | "">("");
  const [notes, setNotes] = useState("");

  const [isSubmitting, setIsSubmitting] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [successSummary, setSuccessSummary] = useState<AdjustSuccessSummary | null>(null);
  const [movementsRefreshKey, setMovementsRefreshKey] = useState(0);

  const [pendingOverride, setPendingOverride] = useState<PendingAdjustOverride | null>(null);
  const [isSubmittingOverride, setIsSubmittingOverride] = useState(false);
  const [overrideError, setOverrideError] = useState<string | null>(null);

  const pendingIdempotencyKeyRef = useRef<string | null>(null);
  const overrideIdempotencyKeyRef = useRef<string | null>(null);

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

  const locationOnHand = getLocationOnHand(selectedVariant, effectiveLocationId);
  const parsedDelta = parseSignedNonZeroDelta(deltaInput);
  const projectedBalance = parsedDelta !== null ? locationOnHand + parsedDelta : null;
  const wouldGoNegative = projectedBalance !== null && projectedBalance < 0;

  const clearFeedbackAndKey = () => {
    pendingIdempotencyKeyRef.current = null;
    setFormError(null);
  };

  const handleLocationChange = (nextLocationId: string) => {
    clearFeedbackAndKey();
    setLocationId(nextLocationId);
  };

  const handleVariantChange = (nextVariantId: string) => {
    clearFeedbackAndKey();
    setVariantId(nextVariantId);
  };

  const applyCommittedSuccess = async (
    data: MovementResultResponse,
    meta: {
      sku: string;
      locationLabel: string;
      quantityDelta: number;
      reasonCode: ReasonCode;
      notes: string;
    },
  ) => {
    setSuccessSummary({
      sku: meta.sku,
      locationLabel: meta.locationLabel,
      quantityDelta: meta.quantityDelta,
      reasonCode: meta.reasonCode,
      notes: meta.notes,
      newOnHandQty: data.on_hand_qty,
      unitCostSnapshot: data.movement.unit_cost_snapshot,
      isNegativeOverride: data.movement.is_negative_override,
      overrideReason: data.movement.override_reason ?? null,
      movementId: data.movement.id,
    });
    setDeltaInput("");
    setReasonCode("");
    setNotes("");
    setMovementsRefreshKey((prev) => prev + 1);
    await refreshOptions();
  };

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setFormError(null);

    if (!selectedLocation || !selectedVariant) {
      setFormError("Please select an active location and SKU variant.");
      return;
    }

    if (parsedDelta === null) {
      setFormError("Enter a non-zero signed whole number (e.g. -2 or +5). Zero is not allowed.");
      return;
    }

    if (!reasonCode) {
      setFormError("Select a mandatory reason code for this manual adjustment.");
      return;
    }

    const cleanedNotes = notes.trim();
    if (!cleanedNotes) {
      setFormError("Enter a mandatory note explaining this adjustment.");
      return;
    }

    const idempotencyKey = pendingIdempotencyKeyRef.current ?? createIdempotencyKey();
    pendingIdempotencyKeyRef.current = idempotencyKey;
    setIsSubmitting(true);

    try {
      const result = await withAutoRefresh<MovementResultResponse>((token) =>
        submitAdjust(
          {
            variant_id: selectedVariant.id,
            location_id: selectedLocation.id,
            quantity_delta: parsedDelta,
            reason_code: reasonCode,
            notes: cleanedNotes,
            allow_negative_override: false,
            override_reason: null,
          },
          idempotencyKey,
          token,
        ),
      );

      if (!result.ok) {
        if (result.status !== null && result.status < 500) {
          pendingIdempotencyKeyRef.current = null;
        }

        const negativeContext = extractNegativeStockContext(result, {
          sku: selectedVariant.sku,
          locationName: selectedLocation.name,
          onHandQty: locationOnHand,
          requestedDelta: parsedDelta,
        });

        if (negativeContext) {
          overrideIdempotencyKeyRef.current = null;
          setOverrideError(null);
          setPendingOverride({
            context: negativeContext,
            variantId: selectedVariant.id,
            locationId: selectedLocation.id,
            locationLabel: `${selectedLocation.code} — ${selectedLocation.name}`,
            quantityDelta: parsedDelta,
            reasonCode,
            notes: cleanedNotes,
          });
          return;
        }

        setFormError(result.message);
        return;
      }

      pendingIdempotencyKeyRef.current = null;
      await applyCommittedSuccess(result.data, {
        sku: selectedVariant.sku,
        locationLabel: `${selectedLocation.code} — ${selectedLocation.name}`,
        quantityDelta: parsedDelta,
        reasonCode,
        notes: cleanedNotes,
      });
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleConfirmOverride = async (overrideReason: string) => {
    if (!pendingOverride) {
      return;
    }

    setOverrideError(null);
    const idempotencyKey = overrideIdempotencyKeyRef.current ?? createIdempotencyKey();
    overrideIdempotencyKeyRef.current = idempotencyKey;
    setIsSubmittingOverride(true);

    try {
      const result = await withAutoRefresh<MovementResultResponse>((token) =>
        submitAdjust(
          {
            variant_id: pendingOverride.variantId,
            location_id: pendingOverride.locationId,
            quantity_delta: pendingOverride.quantityDelta,
            reason_code: pendingOverride.reasonCode,
            notes: pendingOverride.notes,
            allow_negative_override: true,
            override_reason: overrideReason,
          },
          idempotencyKey,
          token,
        ),
      );

      if (!result.ok) {
        if (result.status !== null && result.status < 500) {
          overrideIdempotencyKeyRef.current = null;
        }
        setOverrideError(result.message);
        return;
      }

      const committedMeta = {
        sku: pendingOverride.context.sku,
        locationLabel: pendingOverride.locationLabel,
        quantityDelta: pendingOverride.quantityDelta,
        reasonCode: pendingOverride.reasonCode,
        notes: pendingOverride.notes,
      };
      overrideIdempotencyKeyRef.current = null;
      setPendingOverride(null);
      setOverrideError(null);
      await applyCommittedSuccess(result.data, committedMeta);
    } finally {
      setIsSubmittingOverride(false);
    }
  };

  const handleCancelOverride = () => {
    overrideIdempotencyKeyRef.current = null;
    setOverrideError(null);
    setPendingOverride(null);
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
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="text-2xl font-semibold tracking-tight text-foreground">Adjust Stock</h1>
            <span className="rounded-full border border-sky-200 bg-sky-50 px-2.5 py-0.5 text-xs font-semibold text-sky-800">
              Manager / Admin Only
            </span>
          </div>
          <p className="mt-1 text-sm text-slate-600">
            Log a positive or negative manual correction with a mandatory reason code and note.
            Historical ledger entries remain immutable.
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
            <div className="flex flex-wrap items-center gap-2">
              <p className="font-semibold text-success">
                Adjusted <span className="font-mono">{successSummary.sku}</span> by{" "}
                <span className="font-mono">{formatSignedDelta(successSummary.quantityDelta)}</span>{" "}
                units at {successSummary.locationLabel}
              </p>
              {successSummary.isNegativeOverride && (
                <span className="inline-flex rounded-full border border-amber-300 bg-amber-100 px-2.5 py-0.5 text-xs font-semibold text-amber-900">
                  Negative Stock Override
                </span>
              )}
            </div>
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
                Reason Code
              </dt>
              <dd className="mt-0.5 font-semibold">
                {formatReasonCode(successSummary.reasonCode)}
              </dd>
            </div>
            <div>
              <dt className="text-xs font-medium uppercase tracking-wide text-emerald-800">
                Updated Location Balance
              </dt>
              <dd
                className={`mt-0.5 font-mono font-semibold ${
                  successSummary.newOnHandQty < 0 ? "text-danger" : ""
                }`}
              >
                {successSummary.newOnHandQty} units
              </dd>
            </div>
            <div>
              <dt className="text-xs font-medium uppercase tracking-wide text-emerald-800">
                Unit Cost Snapshot
              </dt>
              <dd className="mt-0.5 font-mono font-semibold">
                ${displayCost(successSummary.unitCostSnapshot, 2)}{" "}
                <span className="text-xs font-normal text-emerald-800">
                  (${displayCost(successSummary.unitCostSnapshot, 4)})
                </span>
              </dd>
            </div>
          </dl>
          <p className="mt-2.5 text-xs text-emerald-900">
            <span className="font-semibold">Note:</span> {successSummary.notes}
          </p>
          {successSummary.isNegativeOverride && successSummary.overrideReason && (
            <p className="mt-2 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-950">
              <span className="font-semibold">Override Reason Logged:</span>{" "}
              {successSummary.overrideReason}
            </p>
          )}
        </div>
      )}

      {!optionsError && (locations.length === 0 || variants.length === 0) ? (
        <section className="rounded-xl border border-border bg-background p-6 text-sm text-slate-600 shadow-xs">
          <p className="font-medium text-foreground">No active locations or SKU variants found.</p>
          <p className="mt-1">
            Add active locations and catalog variants (or run the dev seed script) before logging
            adjustments.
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
            locationLabel="Target Location"
            disabled={isSubmitting || isSubmittingOverride}
            onLocationChange={handleLocationChange}
            onVariantChange={handleVariantChange}
          />

          <div className="grid gap-4 sm:grid-cols-2">
            <div>
              <label
                htmlFor="adjust-quantity-delta"
                className="block text-sm font-medium text-slate-700"
              >
                Signed Quantity Delta
              </label>
              <input
                id="adjust-quantity-delta"
                name="quantity_delta"
                type="text"
                inputMode="numeric"
                required
                disabled={isSubmitting || isSubmittingOverride}
                value={deltaInput}
                onChange={(event) => {
                  clearFeedbackAndKey();
                  setDeltaInput(event.target.value);
                }}
                placeholder="e.g. -2 or +5"
                className="mt-1.5 block w-full rounded-lg border border-border bg-background px-3 py-2 font-mono text-sm text-foreground placeholder:text-slate-400 focus:border-primary focus:outline-none disabled:opacity-60"
              />
              <p className="mt-1 text-xs text-slate-500">
                Use a negative integer to decrease stock or a positive integer to increase stock.
                Zero is rejected.
              </p>
            </div>

            <div>
              <label
                htmlFor="adjust-reason-code"
                className="block text-sm font-medium text-slate-700"
              >
                Reason Code
              </label>
              <select
                id="adjust-reason-code"
                name="reason_code"
                required
                disabled={isSubmitting || isSubmittingOverride}
                value={reasonCode}
                onChange={(event) => {
                  clearFeedbackAndKey();
                  setReasonCode(event.target.value as ReasonCode | "");
                }}
                className="mt-1.5 block w-full rounded-lg border border-border bg-background px-3 py-2 text-sm text-foreground focus:border-primary focus:outline-none disabled:opacity-60"
              >
                <option value="">Select a reason code...</option>
                {REASON_CODE_OPTIONS.map((option) => (
                  <option key={option.value} value={option.value}>
                    {option.label} ({option.value})
                  </option>
                ))}
              </select>
            </div>
          </div>

          {selectedVariant && (
            <section
              aria-label="Projected Adjustment Balance"
              className={`rounded-lg border p-4 ${
                wouldGoNegative
                  ? "border-amber-200 bg-amber-50/70"
                  : "border-border bg-muted"
              }`}
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 className="text-xs font-semibold uppercase tracking-wide text-slate-700">
                  Projected Location Balance
                </h2>
                <span className="text-xs text-slate-500">
                  MWA unit cost stays unchanged (${displayCost(selectedVariant.unit_cost, 2)})
                </span>
              </div>

              {parsedDelta !== null && projectedBalance !== null ? (
                <>
                  <p className="mt-2 font-mono text-sm font-semibold text-foreground">
                    {selectedLocation ? `${selectedLocation.code}: ` : ""}
                    {locationOnHand} →{" "}
                    <span
                      className={
                        wouldGoNegative
                          ? "text-danger"
                          : parsedDelta > 0
                            ? "text-success"
                            : "text-foreground"
                      }
                    >
                      {projectedBalance} units
                    </span>{" "}
                    <span className="text-xs font-normal text-slate-500">
                      ({formatSignedDelta(parsedDelta)})
                    </span>
                  </p>
                  {wouldGoNegative && (
                    <p className="mt-1.5 text-xs text-amber-900">
                      This adjustment brings the location below zero. Submitting will prompt for a
                      mandatory Manager/Admin override reason.
                    </p>
                  )}
                </>
              ) : (
                <p className="mt-2 text-xs text-slate-600">
                  Enter a non-zero signed whole number to preview the projected balance.
                </p>
              )}
            </section>
          )}

          <div>
            <label htmlFor="adjust-notes" className="block text-sm font-medium text-slate-700">
              Adjustment Note <span className="font-normal text-danger">(required)</span>
            </label>
            <textarea
              id="adjust-notes"
              name="notes"
              rows={3}
              required
              maxLength={1000}
              disabled={isSubmitting || isSubmittingOverride}
              value={notes}
              onChange={(event) => {
                clearFeedbackAndKey();
                setNotes(event.target.value);
              }}
              placeholder="Explain why this stock count is being adjusted (e.g. 2 units water-damaged during unpacking)..."
              className="mt-1.5 block w-full rounded-lg border border-border bg-background px-3 py-2 text-sm text-foreground placeholder:text-slate-400 focus:border-primary focus:outline-none disabled:opacity-60"
            />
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
              disabled={
                isSubmitting || isSubmittingOverride || !selectedLocation || !selectedVariant
              }
              className="rounded-lg bg-primary px-5 py-2.5 text-sm font-semibold text-primary-foreground transition-opacity hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-50"
            >
              {isSubmitting ? "Logging Adjustment..." : "Commit Adjustment"}
            </button>
          </div>
        </form>
      )}

      <RecentMovementsTable refreshTrigger={movementsRefreshKey} />

      {pendingOverride && (
        <NegativeStockOverrideModal
          context={pendingOverride.context}
          isSubmitting={isSubmittingOverride}
          errorMessage={overrideError}
          onCancel={handleCancelOverride}
          onConfirm={handleConfirmOverride}
        />
      )}
    </div>
  );
}

export default function AdjustStockPage() {
  return (
    <RequireAuth allowedRoles={["ADMIN", "MANAGER"]}>
      <AdjustStockContent />
    </RequireAuth>
  );
}
