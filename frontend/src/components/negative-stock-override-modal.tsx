"use client";

import { useState, type FormEvent } from "react";

export interface NegativeStockOverrideContext {
  sku: string;
  locationName: string;
  onHandQty: number;
  requestedDelta: number;
}

export interface NegativeStockOverrideModalProps {
  context: NegativeStockOverrideContext;
  isSubmitting: boolean;
  errorMessage: string | null;
  onCancel: () => void;
  onConfirm: (overrideReason: string) => Promise<void>;
}

export function NegativeStockOverrideModal({
  context,
  isSubmitting,
  errorMessage,
  onCancel,
  onConfirm,
}: NegativeStockOverrideModalProps) {
  const [reason, setReason] = useState("");
  const [validationError, setValidationError] = useState<string | null>(null);

  const projectedBalance = context.onHandQty + context.requestedDelta;

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const cleaned = reason.trim();
    if (!cleaned) {
      setValidationError("An override reason is required to authorize negative stock.");
      return;
    }
    setValidationError(null);
    await onConfirm(cleaned);
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="negative-override-title"
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/50 p-4"
    >
      <div className="w-full max-w-lg rounded-xl border border-border bg-background p-6 shadow-lg">
        <div className="flex items-start justify-between gap-3">
          <div>
            <span className="inline-flex rounded-full border border-amber-200 bg-amber-50 px-2.5 py-0.5 text-xs font-semibold text-amber-800">
              Manager / Admin Override
            </span>
            <h2
              id="negative-override-title"
              className="mt-2 text-lg font-semibold text-foreground"
            >
              Negative Stock Blocked
            </h2>
          </div>
        </div>

        <p className="mt-2 text-sm text-slate-600">
          This movement would bring{" "}
          <span className="font-mono font-semibold text-foreground">{context.sku}</span>{" "}
          below zero at{" "}
          <span className="font-semibold text-foreground">{context.locationName}</span>.
          Authorizing an override permanently flags the movement and logs an immutable audit
          record.
        </p>

        <dl className="mt-4 grid grid-cols-3 gap-3 rounded-lg border border-amber-200 bg-amber-50/60 p-3.5 text-center">
          <div>
            <dt className="text-[11px] font-medium uppercase tracking-wide text-slate-600">
              Current On Hand
            </dt>
            <dd className="mt-1 font-mono text-base font-semibold text-foreground">
              {context.onHandQty}
            </dd>
          </div>
          <div>
            <dt className="text-[11px] font-medium uppercase tracking-wide text-slate-600">
              Requested Change
            </dt>
            <dd className="mt-1 font-mono text-base font-semibold text-foreground">
              {context.requestedDelta}
            </dd>
          </div>
          <div>
            <dt className="text-[11px] font-medium uppercase tracking-wide text-slate-600">
              Projected Balance
            </dt>
            <dd className="mt-1 font-mono text-base font-semibold text-danger">
              {projectedBalance}
            </dd>
          </div>
        </dl>

        <form onSubmit={handleSubmit} className="mt-4 space-y-4">
          <div>
            <label
              htmlFor="override-reason"
              className="block text-sm font-medium text-slate-700"
            >
              Mandatory Override Reason
            </label>
            <textarea
              id="override-reason"
              rows={3}
              required
              maxLength={500}
              value={reason}
              disabled={isSubmitting}
              onChange={(event) => {
                setReason(event.target.value);
                if (validationError) {
                  setValidationError(null);
                }
              }}
              placeholder="Explain why stock is being deducted before receipt is logged (e.g., pallet on dock awaiting PO check-in)..."
              className="mt-1.5 block w-full rounded-lg border border-border bg-background px-3 py-2 text-sm text-foreground placeholder:text-slate-400 focus:border-primary focus:outline-none"
            />
          </div>

          {(validationError || errorMessage) && (
            <div
              role="alert"
              className="rounded-lg border border-red-200 bg-red-50 px-3.5 py-2.5 text-sm text-danger"
            >
              {validationError ?? errorMessage}
            </div>
          )}

          <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
            <button
              type="button"
              onClick={onCancel}
              disabled={isSubmitting}
              className="rounded-lg border border-border bg-muted px-4 py-2 text-sm font-medium text-slate-700 transition-colors hover:bg-slate-200/70 disabled:opacity-50"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={isSubmitting}
              className="rounded-lg bg-danger px-4 py-2 text-sm font-semibold text-white transition-opacity hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-50"
            >
              {isSubmitting ? "Authorizing..." : "Confirm Negative Override"}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
