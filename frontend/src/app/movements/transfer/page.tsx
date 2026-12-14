"use client";

import { useMemo, useRef, useState, type FormEvent } from "react";

import { RequireAuth } from "@/components/app-shell";
import {
  NegativeStockOverrideModal,
  type NegativeStockOverrideContext,
} from "@/components/negative-stock-override-modal";
import { RecentMovementsTable } from "@/components/recent-movements-table";
import { useAuth } from "@/hooks/use-auth";
import {
  formatVariantLabel,
  getLocationOnHand,
  useMovementOptions,
} from "@/hooks/use-movement-options";
import {
  createIdempotencyKey,
  submitTransfer,
  withAutoRefresh,
  type TransferResultResponse,
} from "@/lib/api/client";
import {
  extractNegativeStockContext,
  isNegativeOverrideForbiddenError,
  normalizeOptionalText,
  pickDistinctLocationId,
} from "@/lib/movement-helpers";
import { displayCost } from "@/lib/mwa";
import { parsePositiveQuantity } from "@/lib/quantity";

interface TransferSuccessSummary {
  sku: string;
  sourceLabel: string;
  destLabel: string;
  quantity: number;
  transferGroupId: string;
  sourceOnHandQty: number;
  destOnHandQty: number;
  unitCost: string;
  isNegativeOverride: boolean;
  overrideReason: string | null;
}

interface StaffBlockedNotice {
  message: string;
  onHandQty: number | null;
  requestedDelta: number | null;
}

interface PendingTransferOverride {
  context: NegativeStockOverrideContext;
  variantId: string;
  sourceLocationId: string;
  destLocationId: string;
  sourceLabel: string;
  destLabel: string;
  quantity: number;
  notes: string | null;
}

function TransferStockContent() {
  const { canManageStock } = useAuth();
  const { isLoading, isRefreshing, error: optionsError, locations, variants, refreshOptions } =
    useMovementOptions();

  const [variantId, setVariantId] = useState("");
  const [sourceLocationId, setSourceLocationId] = useState("");
  const [destLocationId, setDestLocationId] = useState("");
  const [quantityInput, setQuantityInput] = useState("1");
  const [notes, setNotes] = useState("");

  const [isSubmitting, setIsSubmitting] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [staffBlockedNotice, setStaffBlockedNotice] = useState<StaffBlockedNotice | null>(null);
  const [successSummary, setSuccessSummary] = useState<TransferSuccessSummary | null>(null);
  const [movementsRefreshKey, setMovementsRefreshKey] = useState(0);

  const [pendingOverride, setPendingOverride] = useState<PendingTransferOverride | null>(null);
  const [isSubmittingOverride, setIsSubmittingOverride] = useState(false);
  const [overrideError, setOverrideError] = useState<string | null>(null);

  const pendingIdempotencyKeyRef = useRef<string | null>(null);
  const overrideIdempotencyKeyRef = useRef<string | null>(null);

  const effectiveVariantId = useMemo(() => {
    if (variantId && variants.some((v) => v.id === variantId)) {
      return variantId;
    }
    return variants[0]?.id ?? "";
  }, [variantId, variants]);

  const effectiveSourceId = useMemo(() => {
    if (sourceLocationId && locations.some((loc) => loc.id === sourceLocationId)) {
      return sourceLocationId;
    }
    return locations[0]?.id ?? "";
  }, [sourceLocationId, locations]);

  const effectiveDestId = useMemo(
    () => pickDistinctLocationId(locations, effectiveSourceId, destLocationId),
    [locations, effectiveSourceId, destLocationId],
  );

  const selectedVariant = useMemo(
    () => variants.find((v) => v.id === effectiveVariantId),
    [variants, effectiveVariantId],
  );

  const sourceLocation = useMemo(
    () => locations.find((loc) => loc.id === effectiveSourceId),
    [locations, effectiveSourceId],
  );

  const destLocation = useMemo(
    () => locations.find((loc) => loc.id === effectiveDestId),
    [locations, effectiveDestId],
  );

  const sourceOnHand = getLocationOnHand(selectedVariant, effectiveSourceId);
  const destOnHand = getLocationOnHand(selectedVariant, effectiveDestId);
  const parsedQty = parsePositiveQuantity(quantityInput);
  const projectedSourceBalance = parsedQty !== null ? sourceOnHand - parsedQty : null;
  const projectedDestBalance = parsedQty !== null ? destOnHand + parsedQty : null;
  const wouldSourceGoNegative = projectedSourceBalance !== null && projectedSourceBalance < 0;

  const clearFeedbackAndKey = () => {
    pendingIdempotencyKeyRef.current = null;
    setFormError(null);
    setStaffBlockedNotice(null);
  };

  const handleSourceChange = (nextSourceId: string) => {
    clearFeedbackAndKey();
    if (nextSourceId === effectiveDestId) {
      setDestLocationId(effectiveSourceId);
    }
    setSourceLocationId(nextSourceId);
  };

  const handleDestChange = (nextDestId: string) => {
    clearFeedbackAndKey();
    if (nextDestId === effectiveSourceId) {
      setSourceLocationId(effectiveDestId);
    }
    setDestLocationId(nextDestId);
  };

  const handleSwapLocations = () => {
    if (!effectiveSourceId || !effectiveDestId) {
      return;
    }
    clearFeedbackAndKey();
    setSourceLocationId(effectiveDestId);
    setDestLocationId(effectiveSourceId);
  };

  const applyCommittedSuccess = async (
    data: TransferResultResponse,
    meta: { sku: string; sourceLabel: string; destLabel: string; quantity: number },
  ) => {
    setSuccessSummary({
      sku: meta.sku,
      sourceLabel: meta.sourceLabel,
      destLabel: meta.destLabel,
      quantity: meta.quantity,
      transferGroupId: data.transfer_group_id,
      sourceOnHandQty: data.source_on_hand_qty,
      destOnHandQty: data.dest_on_hand_qty,
      unitCost: data.unit_cost,
      isNegativeOverride: data.outbound_movement.is_negative_override,
      overrideReason: data.outbound_movement.override_reason ?? null,
    });
    setQuantityInput("1");
    setNotes("");
    setMovementsRefreshKey((prev) => prev + 1);
    await refreshOptions();
  };

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setFormError(null);
    setStaffBlockedNotice(null);

    if (!selectedVariant || !sourceLocation || !destLocation) {
      setFormError("Select a SKU variant and two distinct active locations.");
      return;
    }

    if (sourceLocation.id === destLocation.id) {
      setFormError("Source and destination locations must be different.");
      return;
    }

    if (parsedQty === null) {
      setFormError("Enter a whole-number quantity greater than 0.");
      return;
    }

    const cleanedNotes = normalizeOptionalText(notes);
    const idempotencyKey = pendingIdempotencyKeyRef.current ?? createIdempotencyKey();
    pendingIdempotencyKeyRef.current = idempotencyKey;
    setIsSubmitting(true);

    try {
      const result = await withAutoRefresh<TransferResultResponse>((token) =>
        submitTransfer(
          {
            variant_id: selectedVariant.id,
            source_location_id: sourceLocation.id,
            dest_location_id: destLocation.id,
            quantity: parsedQty,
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
          locationName: sourceLocation.name,
          onHandQty: sourceOnHand,
          requestedDelta: -parsedQty,
        });

        if (negativeContext) {
          if (canManageStock) {
            overrideIdempotencyKeyRef.current = null;
            setOverrideError(null);
            setPendingOverride({
              context: negativeContext,
              variantId: selectedVariant.id,
              sourceLocationId: sourceLocation.id,
              destLocationId: destLocation.id,
              sourceLabel: `${sourceLocation.code} — ${sourceLocation.name}`,
              destLabel: `${destLocation.code} — ${destLocation.name}`,
              quantity: parsedQty,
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
            onHandQty: sourceOnHand,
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
        sourceLabel: `${sourceLocation.code} — ${sourceLocation.name}`,
        destLabel: `${destLocation.code} — ${destLocation.name}`,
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
      const result = await withAutoRefresh<TransferResultResponse>((token) =>
        submitTransfer(
          {
            variant_id: pendingOverride.variantId,
            source_location_id: pendingOverride.sourceLocationId,
            dest_location_id: pendingOverride.destLocationId,
            quantity: pendingOverride.quantity,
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
        sourceLabel: pendingOverride.sourceLabel,
        destLabel: pendingOverride.destLabel,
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
          <h1 className="text-2xl font-semibold tracking-tight text-foreground">Transfer Stock</h1>
          <p className="mt-1 text-sm text-slate-600">
            Atomically move inventory between active locations with paired{" "}
            <span className="font-mono text-xs">TRANSFER_OUT</span> and{" "}
            <span className="font-mono text-xs">TRANSFER_IN</span> ledger entries.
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
                Transferred {successSummary.quantity} units of{" "}
                <span className="font-mono">{successSummary.sku}</span> from{" "}
                {successSummary.sourceLabel} to {successSummary.destLabel}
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
                Transfer Group ID
              </dt>
              <dd className="mt-0.5 break-all font-mono text-xs font-semibold">
                {successSummary.transferGroupId}
              </dd>
            </div>
            <div>
              <dt className="text-xs font-medium uppercase tracking-wide text-emerald-800">
                Source Balance After
              </dt>
              <dd
                className={`mt-0.5 font-mono font-semibold ${
                  successSummary.sourceOnHandQty < 0 ? "text-danger" : ""
                }`}
              >
                {successSummary.sourceOnHandQty} units
              </dd>
            </div>
            <div>
              <dt className="text-xs font-medium uppercase tracking-wide text-emerald-800">
                Destination Balance After
              </dt>
              <dd className="mt-0.5 font-mono font-semibold">
                {successSummary.destOnHandQty} units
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
          <p className="font-semibold text-amber-900">Transfer Blocked — Insufficient Source Stock</p>
          <p className="mt-1">{staffBlockedNotice.message}</p>
          {staffBlockedNotice.onHandQty !== null && staffBlockedNotice.requestedDelta !== null && (
            <p className="mt-2 font-mono text-xs text-amber-900">
              Source on hand: {staffBlockedNotice.onHandQty} · Outbound change:{" "}
              {staffBlockedNotice.requestedDelta} · Projected source:{" "}
              {staffBlockedNotice.onHandQty + staffBlockedNotice.requestedDelta}
            </p>
          )}
          <p className="mt-2 text-xs text-amber-900">
            Staff accounts cannot bring a source location below zero. Reduce the transfer quantity
            or ask a Manager or Admin to authorize a negative-stock override.
          </p>
        </div>
      )}

      {!optionsError && (locations.length < 2 || variants.length === 0) ? (
        <section className="rounded-xl border border-border bg-background p-6 text-sm text-slate-600 shadow-xs">
          <p className="font-medium text-foreground">
            Inter-location transfers require at least 2 active locations and 1 active SKU variant.
          </p>
          <p className="mt-1">
            Add active locations and catalog variants (or run the dev seed script) before
            transferring stock.
          </p>
        </section>
      ) : (
        <form
          onSubmit={handleSubmit}
          className="space-y-6 rounded-xl border border-border bg-background p-6 shadow-xs"
        >
          {/* Variant selector + overview */}
          <div className="space-y-4">
            <div>
              <label
                htmlFor="transfer-variant"
                className="block text-sm font-medium text-slate-700"
              >
                SKU Variant
              </label>
              <select
                id="transfer-variant"
                value={effectiveVariantId}
                disabled={isSubmitting || isSubmittingOverride || variants.length === 0}
                onChange={(event) => {
                  clearFeedbackAndKey();
                  setVariantId(event.target.value);
                }}
                className="mt-1.5 block w-full rounded-lg border border-border bg-background px-3 py-2 text-sm text-foreground focus:border-primary focus:outline-none disabled:opacity-60"
              >
                {variants.map((variant) => (
                  <option key={variant.id} value={variant.id}>
                    {formatVariantLabel(variant)}
                  </option>
                ))}
              </select>
            </div>

            {/* Source & Destination selectors with Swap */}
            <div className="grid items-end gap-4 sm:grid-cols-[1fr_auto_1fr]">
              <div>
                <label
                  htmlFor="transfer-source-location"
                  className="block text-sm font-medium text-slate-700"
                >
                  Source Location (Outbound)
                </label>
                <select
                  id="transfer-source-location"
                  value={effectiveSourceId}
                  disabled={isSubmitting || isSubmittingOverride}
                  onChange={(event) => handleSourceChange(event.target.value)}
                  className="mt-1.5 block w-full rounded-lg border border-border bg-background px-3 py-2 text-sm text-foreground focus:border-primary focus:outline-none disabled:opacity-60"
                >
                  {locations.map((loc) => (
                    <option key={loc.id} value={loc.id}>
                      {loc.code} — {loc.name}
                    </option>
                  ))}
                </select>
              </div>

              <button
                type="button"
                onClick={handleSwapLocations}
                disabled={isSubmitting || isSubmittingOverride || locations.length < 2}
                aria-label="Swap source and destination locations"
                className="rounded-lg border border-border bg-muted px-3 py-2 text-xs font-semibold text-slate-700 transition-colors hover:bg-slate-200/70 disabled:opacity-50"
              >
                Swap ⇄
              </button>

              <div>
                <label
                  htmlFor="transfer-dest-location"
                  className="block text-sm font-medium text-slate-700"
                >
                  Destination Location (Inbound)
                </label>
                <select
                  id="transfer-dest-location"
                  value={effectiveDestId}
                  disabled={isSubmitting || isSubmittingOverride}
                  onChange={(event) => handleDestChange(event.target.value)}
                  className="mt-1.5 block w-full rounded-lg border border-border bg-background px-3 py-2 text-sm text-foreground focus:border-primary focus:outline-none disabled:opacity-60"
                >
                  {locations.map((loc) => (
                    <option key={loc.id} value={loc.id} disabled={loc.id === effectiveSourceId}>
                      {loc.code} — {loc.name}
                      {loc.id === effectiveSourceId ? " (selected as source)" : ""}
                    </option>
                  ))}
                </select>
              </div>
            </div>
          </div>

          <div className="grid gap-4 sm:grid-cols-2">
            <div>
              <label
                htmlFor="transfer-quantity"
                className="block text-sm font-medium text-slate-700"
              >
                Quantity to Transfer
              </label>
              <input
                id="transfer-quantity"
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
              <label htmlFor="transfer-notes" className="block text-sm font-medium text-slate-700">
                Notes <span className="font-normal text-slate-400">(optional)</span>
              </label>
              <input
                id="transfer-notes"
                name="notes"
                type="text"
                maxLength={1000}
                disabled={isSubmitting || isSubmittingOverride}
                value={notes}
                onChange={(event) => {
                  clearFeedbackAndKey();
                  setNotes(event.target.value);
                }}
                placeholder="e.g. Storefront restock van run"
                className="mt-1.5 block w-full rounded-lg border border-border bg-background px-3 py-2 text-sm text-foreground placeholder:text-slate-400 focus:border-primary focus:outline-none disabled:opacity-60"
              />
            </div>
          </div>

          {/* Live Before/After Preview for Both Locations */}
          {selectedVariant && sourceLocation && destLocation && (
            <section
              aria-label="Projected Transfer Balances"
              className={`rounded-lg border p-4 ${
                wouldSourceGoNegative
                  ? "border-amber-200 bg-amber-50/70"
                  : "border-sky-200 bg-sky-50/60"
              }`}
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 className="text-xs font-semibold uppercase tracking-wide text-slate-700">
                  Live Before / After Balances
                </h2>
                <span className="text-xs text-slate-500">
                  Total stock ({selectedVariant.total_on_hand_qty} units) &amp; MWA cost ($
                  {displayCost(selectedVariant.unit_cost, 2)}) remain unchanged
                </span>
              </div>

              {parsedQty !== null &&
              projectedSourceBalance !== null &&
              projectedDestBalance !== null ? (
                <>
                  <dl className="mt-3 grid gap-3 sm:grid-cols-2">
                    <div className="rounded-lg border border-border bg-background p-3">
                      <dt className="text-xs font-medium uppercase tracking-wide text-slate-500">
                        Source: {sourceLocation.code} — {sourceLocation.name}
                      </dt>
                      <dd className="mt-1 font-mono text-sm font-semibold text-foreground">
                        {sourceOnHand} →{" "}
                        <span
                          className={wouldSourceGoNegative ? "text-danger" : "text-foreground"}
                        >
                          {projectedSourceBalance} units
                        </span>{" "}
                        <span className="text-xs font-normal text-slate-500">(-{parsedQty})</span>
                      </dd>
                    </div>

                    <div className="rounded-lg border border-border bg-background p-3">
                      <dt className="text-xs font-medium uppercase tracking-wide text-slate-500">
                        Destination: {destLocation.code} — {destLocation.name}
                      </dt>
                      <dd className="mt-1 font-mono text-sm font-semibold text-foreground">
                        {destOnHand} →{" "}
                        <span className="text-success">{projectedDestBalance} units</span>{" "}
                        <span className="text-xs font-normal text-slate-500">(+{parsedQty})</span>
                      </dd>
                    </div>
                  </dl>

                  {wouldSourceGoNegative && (
                    <p className="mt-2.5 text-xs text-amber-900">
                      {canManageStock
                        ? `This transfer brings ${sourceLocation.code} below zero. Submitting will prompt for a mandatory Manager/Admin override reason.`
                        : `This transfer exceeds available stock at ${sourceLocation.code} and will be blocked for Staff accounts.`}
                    </p>
                  )}
                </>
              ) : (
                <p className="mt-2 text-xs text-slate-600">
                  Enter a positive whole-number quantity to preview the updated balances at both
                  locations.
                </p>
              )}
            </section>
          )}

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
                isSubmitting ||
                isSubmittingOverride ||
                !selectedVariant ||
                !sourceLocation ||
                !destLocation ||
                sourceLocation.id === destLocation.id
              }
              className="rounded-lg bg-primary px-5 py-2.5 text-sm font-semibold text-primary-foreground transition-opacity hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-50"
            >
              {isSubmitting ? "Transferring Stock..." : "Commit Transfer"}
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

export default function TransferStockPage() {
  return (
    <RequireAuth>
      <TransferStockContent />
    </RequireAuth>
  );
}
