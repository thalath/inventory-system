"use client";

import { useMemo, useRef, useState, type FormEvent } from "react";

import { RequireAuth } from "@/components/app-shell";
import { MovementSelectorFields } from "@/components/movement-selector-fields";
import {
  NegativeStockOverrideModal,
  type NegativeStockOverrideContext,
} from "@/components/negative-stock-override-modal";
import { RecentMovementsTable } from "@/components/recent-movements-table";
import { useAuth } from "@/hooks/use-auth";
import { getLocationOnHand, useMovementOptions } from "@/hooks/use-movement-options";
import {
  createIdempotencyKey,
  submitDeduct,
  withAutoRefresh,
  type MovementResultResponse,
} from "@/lib/api/client";
import {
  extractNegativeStockContext,
  isNegativeOverrideForbiddenError,
  normalizeOptionalText,
} from "@/lib/movement-helpers";
import { displayCost } from "@/lib/mwa";
import { parsePositiveQuantity } from "@/lib/quantity";

interface DeductSuccessSummary {
  sku: string;
  locationLabel: string;
  quantity: number;
  newOnHandQty: number;
  unitCostSnapshot: string;
  isNegativeOverride: boolean;
  overrideReason: string | null;
  referenceId: string | null;
  movementId: string;
}

interface StaffBlockedNotice {
  message: string;
  onHandQty: number | null;
  requestedDelta: number | null;
}

interface PendingOverrideSubmission {
  context: NegativeStockOverrideContext;
  variantId: string;
  locationId: string;
  locationLabel: string;
  quantity: number;
  referenceId: string | null;
  notes: string | null;
}

function DeductStockContent() {
  const { canManageStock } = useAuth();
  const { isLoading, isRefreshing, error: optionsError, locations, variants, refreshOptions } =
    useMovementOptions();

  const [locationId, setLocationId] = useState("");
  const [variantId, setVariantId] = useState("");
  const [quantityInput, setQuantityInput] = useState("1");
  const [referenceId, setReferenceId] = useState("");
  const [notes, setNotes] = useState("");

  const [isSubmitting, setIsSubmitting] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [staffBlockedNotice, setStaffBlockedNotice] = useState<StaffBlockedNotice | null>(null);
  const [successSummary, setSuccessSummary] = useState<DeductSuccessSummary | null>(null);
  const [movementsRefreshKey, setMovementsRefreshKey] = useState(0);

  const [pendingOverride, setPendingOverride] = useState<PendingOverrideSubmission | null>(null);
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
  const parsedQty = parsePositiveQuantity(quantityInput);
  const projectedLocationBalance = parsedQty !== null ? locationOnHand - parsedQty : null;
  const wouldGoNegative = projectedLocationBalance !== null && projectedLocationBalance < 0;

  const clearFeedbackAndKey = () => {
    pendingIdempotencyKeyRef.current = null;
    setFormError(null);
    setStaffBlockedNotice(null);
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
    meta: { sku: string; locationLabel: string; quantity: number },
  ) => {
    setSuccessSummary({
      sku: meta.sku,
      locationLabel: meta.locationLabel,
      quantity: meta.quantity,
      newOnHandQty: data.on_hand_qty,
      unitCostSnapshot: data.movement.unit_cost_snapshot,
      isNegativeOverride: data.movement.is_negative_override,
      overrideReason: data.movement.override_reason ?? null,
      referenceId: data.movement.reference_id ?? null,
      movementId: data.movement.id,
    });
    setQuantityInput("1");
    setReferenceId("");
    setNotes("");
    setMovementsRefreshKey((prev) => prev + 1);
    await refreshOptions();
  };

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setFormError(null);
    setStaffBlockedNotice(null);

    if (!selectedLocation || !selectedVariant) {
      setFormError("Please select an active location and SKU variant.");
      return;
    }

    if (parsedQty === null) {
      setFormError("Enter a whole-number quantity greater than 0.");
      return;
    }

    const cleanedReference = normalizeOptionalText(referenceId);
    const cleanedNotes = normalizeOptionalText(notes);
    const idempotencyKey = pendingIdempotencyKeyRef.current ?? createIdempotencyKey();
    pendingIdempotencyKeyRef.current = idempotencyKey;
    setIsSubmitting(true);

    try {
      const result = await withAutoRefresh<MovementResultResponse>((token) =>
        submitDeduct(
          {
            variant_id: selectedVariant.id,
            location_id: selectedLocation.id,
            quantity: parsedQty,
            reference_id: cleanedReference,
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
          requestedDelta: -parsedQty,
        });

        if (negativeContext) {
          if (canManageStock) {
            overrideIdempotencyKeyRef.current = null;
            setOverrideError(null);
            setPendingOverride({
              context: negativeContext,
              variantId: selectedVariant.id,
              locationId: selectedLocation.id,
              locationLabel: `${selectedLocation.code} — ${selectedLocation.name}`,
              quantity: parsedQty,
              referenceId: cleanedReference,
              notes: cleanedNotes,
            });
          } else {
            setStaffBlockedNotice({
              message: result.message,
              onHandQty: negativeContext.onHandQty,
              requestedDelta: negativeContext.requestedDelta,
            });
          }
          return;
        }

        if (isNegativeOverrideForbiddenError(result)) {
          setStaffBlockedNotice({
            message: result.message,
            onHandQty: locationOnHand,
            requestedDelta: -parsedQty,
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
        quantity: parsedQty,
      });
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleConfirmOverride = async (overrideReason: string) => {
    if (!pendingOverride || !canManageStock) {
      return;
    }

    setOverrideError(null);
    const idempotencyKey = overrideIdempotencyKeyRef.current ?? createIdempotencyKey();
    overrideIdempotencyKeyRef.current = idempotencyKey;
    setIsSubmittingOverride(true);

    try {
      const result = await withAutoRefresh<MovementResultResponse>((token) =>
        submitDeduct(
          {
            variant_id: pendingOverride.variantId,
            location_id: pendingOverride.locationId,
            quantity: pendingOverride.quantity,
            reference_id: pendingOverride.referenceId,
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
        quantity: pendingOverride.quantity,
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
          <h1 className="text-2xl font-semibold tracking-tight text-foreground">Deduct Stock</h1>
          <p className="mt-1 text-sm text-slate-600">
            Record manual stock-out or sales fulfillment deductions. Negative stock is blocked by
            default.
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
                Deducted -{successSummary.quantity} units of{" "}
                <span className="font-mono">{successSummary.sku}</span> from{" "}
                {successSummary.locationLabel}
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
            <div>
              <dt className="text-xs font-medium uppercase tracking-wide text-emerald-800">
                Reference
              </dt>
              <dd className="mt-0.5 font-mono font-semibold">
                {successSummary.referenceId ?? "—"}
              </dd>
            </div>
          </dl>
          {successSummary.isNegativeOverride && successSummary.overrideReason && (
            <p className="mt-2.5 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-950">
              <span className="font-semibold">Override Reason Logged:</span>{" "}
              {successSummary.overrideReason}
            </p>
          )}
        </div>
      )}

      {staffBlockedNotice && (
        <div
          role="alert"
          className="rounded-xl border border-amber-300 bg-amber-50 p-4 text-sm text-amber-950"
        >
          <p className="font-semibold text-amber-900">Negative Stock Blocked</p>
          <p className="mt-1">{staffBlockedNotice.message}</p>
          {staffBlockedNotice.onHandQty !== null && staffBlockedNotice.requestedDelta !== null && (
            <p className="mt-2 font-mono text-xs text-amber-900">
              On hand: {staffBlockedNotice.onHandQty} · Requested change:{" "}
              {staffBlockedNotice.requestedDelta} · Projected:{" "}
              {staffBlockedNotice.onHandQty + staffBlockedNotice.requestedDelta}
            </p>
          )}
          <p className="mt-2 text-xs text-amber-900">
            Staff accounts cannot deduct stock below zero. Reduce the quantity or ask a Manager or
            Admin to authorize a negative-stock override.
          </p>
        </div>
      )}

      {!optionsError && (locations.length === 0 || variants.length === 0) ? (
        <section className="rounded-xl border border-border bg-background p-6 text-sm text-slate-600 shadow-xs">
          <p className="font-medium text-foreground">No active locations or SKU variants found.</p>
          <p className="mt-1">
            Add active locations and catalog variants (or run the dev seed script) before deducting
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
            locationLabel="Source Location"
            disabled={isSubmitting || isSubmittingOverride}
            onLocationChange={handleLocationChange}
            onVariantChange={handleVariantChange}
          />

          <div className="grid gap-4 sm:grid-cols-2">
            <div>
              <label
                htmlFor="deduct-quantity"
                className="block text-sm font-medium text-slate-700"
              >
                Quantity to Deduct
              </label>
              <input
                id="deduct-quantity"
                name="quantity"
                type="number"
                inputMode="numeric"
                min={1}
                step={1}
                required
                disabled={isSubmitting || isSubmittingOverride}
                value={quantityInput}
                onChange={(event) => {
                  clearFeedbackAndKey();
                  setQuantityInput(event.target.value);
                }}
                placeholder="e.g. 5"
                className="mt-1.5 block w-full rounded-lg border border-border bg-background px-3 py-2 font-mono text-sm text-foreground placeholder:text-slate-400 focus:border-primary focus:outline-none disabled:opacity-60"
              />
            </div>

            <div>
              <label
                htmlFor="deduct-reference"
                className="block text-sm font-medium text-slate-700"
              >
                External Reference <span className="font-normal text-slate-400">(optional)</span>
              </label>
              <input
                id="deduct-reference"
                name="reference_id"
                type="text"
                maxLength={128}
                disabled={isSubmitting || isSubmittingOverride}
                value={referenceId}
                onChange={(event) => {
                  clearFeedbackAndKey();
                  setReferenceId(event.target.value);
                }}
                placeholder="e.g. Order #1042"
                className="mt-1.5 block w-full rounded-lg border border-border bg-background px-3 py-2 text-sm text-foreground placeholder:text-slate-400 focus:border-primary focus:outline-none disabled:opacity-60"
              />
            </div>
          </div>

          {selectedVariant && (
            <section
              aria-label="Projected Deduction Balance"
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

              {parsedQty !== null && projectedLocationBalance !== null ? (
                <>
                  <p className="mt-2 font-mono text-sm font-semibold text-foreground">
                    {selectedLocation ? `${selectedLocation.code}: ` : ""}
                    {locationOnHand} →{" "}
                    <span className={wouldGoNegative ? "text-danger" : "text-foreground"}>
                      {projectedLocationBalance} units
                    </span>{" "}
                    <span className="text-xs font-normal text-slate-500">(-{parsedQty})</span>
                  </p>
                  {wouldGoNegative && (
                    <p className="mt-1.5 text-xs text-amber-900">
                      {canManageStock
                        ? "This deduction goes below zero. Submitting will prompt for a mandatory Manager/Admin override reason."
                        : "This deduction exceeds available on-hand stock and will be blocked for Staff accounts."}
                    </p>
                  )}
                </>
              ) : (
                <p className="mt-2 text-xs text-slate-600">
                  Enter a positive whole-number quantity to preview the projected balance.
                </p>
              )}
            </section>
          )}

          <div>
            <label htmlFor="deduct-notes" className="block text-sm font-medium text-slate-700">
              Notes <span className="font-normal text-slate-400">(optional)</span>
            </label>
            <textarea
              id="deduct-notes"
              name="notes"
              rows={2}
              maxLength={1000}
              disabled={isSubmitting || isSubmittingOverride}
              value={notes}
              onChange={(event) => {
                clearFeedbackAndKey();
                setNotes(event.target.value);
              }}
              placeholder="e.g. Fulfilled retail counter sale"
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
              {isSubmitting ? "Deducting Stock..." : "Commit Deduction"}
            </button>
          </div>
        </form>
      )}

      <RecentMovementsTable refreshTrigger={movementsRefreshKey} />

      {canManageStock && pendingOverride && (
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

export default function DeductStockPage() {
  return (
    <RequireAuth>
      <DeductStockContent />
    </RequireAuth>
  );
}
