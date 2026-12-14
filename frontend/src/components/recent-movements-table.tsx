"use client";

import { useCallback, useEffect, useRef, useState } from "react";

import {
  fetchMovements,
  withAutoRefresh,
  type MovementReadItem,
  type MovementType,
} from "@/lib/api/client";
import {
  formatMovementTypeLabel,
  formatReasonCode,
  formatSignedDelta,
} from "@/lib/movement-helpers";
import { displayCost } from "@/lib/mwa";

export interface RecentMovementsTableProps {
  refreshTrigger?: number;
  pageSize?: number;
  title?: string;
}

function movementTypeBadgeClass(movementType: MovementType): string {
  switch (movementType) {
    case "RECEIVE":
      return "border-emerald-200 bg-emerald-50 text-emerald-800";
    case "DEDUCT":
      return "border-rose-200 bg-rose-50 text-rose-800";
    case "ADJUST":
      return "border-amber-200 bg-amber-50 text-amber-900";
    case "TRANSFER_OUT":
      return "border-indigo-200 bg-indigo-50 text-indigo-800";
    case "TRANSFER_IN":
      return "border-sky-200 bg-sky-50 text-sky-800";
  }
}

function formatTimestamp(isoString: string): string {
  const date = new Date(isoString);
  if (Number.isNaN(date.getTime())) {
    return isoString;
  }
  return new Intl.DateTimeFormat(undefined, {
    month: "short",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  }).format(date);
}

export function RecentMovementsTable({
  refreshTrigger = 0,
  pageSize = 15,
  title = "Recent Ledger Movements",
}: RecentMovementsTableProps) {
  const [items, setItems] = useState<MovementReadItem[]>([]);
  const [total, setTotal] = useState(0);
  const [isLoading, setIsLoading] = useState(true);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const hasLoadedRef = useRef(false);
  const requestCounterRef = useRef(0);

  const loadMovements = useCallback(async () => {
    const requestId = ++requestCounterRef.current;

    if (hasLoadedRef.current) {
      setIsRefreshing(true);
    } else {
      setIsLoading(true);
    }
    setError(null);

    const result = await withAutoRefresh((token) =>
      fetchMovements({ page: 1, pageSize }, token),
    );

    if (requestId !== requestCounterRef.current) {
      return;
    }

    if (!result.ok) {
      setError(result.message);
      setIsLoading(false);
      setIsRefreshing(false);
      return;
    }

    hasLoadedRef.current = true;
    setItems(result.data.items);
    setTotal(result.data.total);
    setIsLoading(false);
    setIsRefreshing(false);
  }, [pageSize]);

  useEffect(() => {
    void loadMovements();
  }, [loadMovements, refreshTrigger]);

  return (
    <section
      aria-label={title}
      className="rounded-xl border border-border bg-background shadow-xs"
    >
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border px-5 py-4">
        <div>
          <h2 className="text-base font-semibold text-foreground">{title}</h2>
          <p className="text-xs text-slate-500">
            {total > 0
              ? `Showing latest ${Math.min(items.length, total)} of ${total} immutable ledger entries`
              : "Append-only stock ledger entries ordered newest first"}
          </p>
        </div>

        <button
          type="button"
          onClick={() => void loadMovements()}
          disabled={isLoading || isRefreshing}
          className="rounded-lg border border-border bg-muted px-3 py-1.5 text-xs font-medium text-slate-700 transition-colors hover:bg-slate-200/70 disabled:opacity-50"
        >
          {isRefreshing ? "Refreshing..." : "Refresh"}
        </button>
      </div>

      {error && (
        <div
          role="alert"
          className="flex flex-wrap items-center justify-between gap-3 border-b border-red-200 bg-red-50 px-5 py-3 text-sm text-danger"
        >
          <span>Failed to load recent movements: {error}</span>
          <button
            type="button"
            onClick={() => void loadMovements()}
            className="rounded-lg border border-red-300 bg-white px-3 py-1 text-xs font-semibold text-danger hover:bg-red-50"
          >
            Retry
          </button>
        </div>
      )}

      {isLoading ? (
        <div className="space-y-2.5 p-5">
          <div className="h-8 animate-pulse rounded bg-slate-100" />
          <div className="h-8 animate-pulse rounded bg-slate-100" />
          <div className="h-8 animate-pulse rounded bg-slate-100" />
        </div>
      ) : items.length === 0 ? (
        <div className="px-5 py-8 text-center text-sm text-slate-500">
          No stock movements recorded yet.
        </div>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full min-w-[780px] border-collapse text-left text-xs">
            <thead>
              <tr className="border-b border-border bg-muted/60 text-[11px] font-semibold uppercase tracking-wide text-slate-500">
                <th className="px-4 py-2.5">Timestamp</th>
                <th className="px-4 py-2.5">SKU</th>
                <th className="px-4 py-2.5">Location</th>
                <th className="px-4 py-2.5">Type &amp; Flags</th>
                <th className="px-4 py-2.5 text-right">Delta</th>
                <th className="px-4 py-2.5 text-right">Balance After</th>
                <th className="px-4 py-2.5 text-right">Unit Cost</th>
                <th className="px-4 py-2.5">Actor</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {items.map((item) => {
                const isPositive = item.quantity_delta > 0;
                return (
                  <tr key={item.id} className="align-top hover:bg-muted/40">
                    <td
                      className="whitespace-nowrap px-4 py-2.5 font-mono text-[11px] text-slate-600"
                      title={item.created_at}
                    >
                      {formatTimestamp(item.created_at)}
                    </td>
                    <td className="px-4 py-2.5">
                      <div className="font-mono font-semibold text-foreground">{item.sku}</div>
                      <div className="max-w-[180px] truncate text-[11px] text-slate-500">
                        {item.product_name}
                      </div>
                    </td>
                    <td className="whitespace-nowrap px-4 py-2.5">
                      <div className="font-mono font-medium text-foreground">
                        {item.location_code}
                      </div>
                      <div className="text-[11px] text-slate-500">{item.location_name}</div>
                    </td>
                    <td className="px-4 py-2.5">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span
                          className={`inline-flex rounded-full border px-2 py-0.5 text-[11px] font-semibold ${movementTypeBadgeClass(item.movement_type)}`}
                        >
                          {formatMovementTypeLabel(item.movement_type)}
                        </span>
                        {item.is_negative_override && (
                          <span
                            title={item.override_reason ?? "Negative stock override"}
                            className="inline-flex rounded-full border border-amber-300 bg-amber-100 px-2 py-0.5 text-[11px] font-semibold text-amber-950"
                          >
                            Negative Override
                          </span>
                        )}
                      </div>
                      {item.reason_code && (
                        <div className="mt-1 text-[11px] font-medium text-slate-600">
                          Reason: {formatReasonCode(item.reason_code)}
                        </div>
                      )}
                      {item.transfer_group_id && (
                        <div
                          className="mt-0.5 font-mono text-[10px] text-slate-500"
                          title={item.transfer_group_id}
                        >
                          Group: {item.transfer_group_id.slice(0, 8)}
                        </div>
                      )}
                      {item.is_negative_override && item.override_reason && (
                        <div className="mt-0.5 max-w-[240px] truncate text-[11px] text-amber-900">
                          Override: {item.override_reason}
                        </div>
                      )}
                      {item.notes && (
                        <div
                          className="mt-0.5 max-w-[240px] truncate text-[11px] text-slate-500"
                          title={item.notes}
                        >
                          {item.notes}
                        </div>
                      )}
                    </td>
                    <td
                      className={`whitespace-nowrap px-4 py-2.5 text-right font-mono font-semibold ${
                        isPositive ? "text-success" : "text-danger"
                      }`}
                    >
                      {formatSignedDelta(item.quantity_delta)}
                    </td>
                    <td
                      className={`whitespace-nowrap px-4 py-2.5 text-right font-mono font-semibold ${
                        item.balance_after < 0 ? "text-danger" : "text-foreground"
                      }`}
                    >
                      {item.balance_after}
                    </td>
                    <td
                      className="whitespace-nowrap px-4 py-2.5 text-right font-mono text-slate-700"
                      title={`$${displayCost(item.unit_cost_snapshot, 4)}`}
                    >
                      ${displayCost(item.unit_cost_snapshot, 2)}
                    </td>
                    <td className="whitespace-nowrap px-4 py-2.5 text-slate-700">
                      {item.created_by_name}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
