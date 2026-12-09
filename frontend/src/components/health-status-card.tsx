"use client";

import { useCallback, useEffect, useState } from "react";

import { fetchHealthReady, type HealthReadyResult } from "@/lib/api/client";

type StatusViewState =
  | { kind: "loading" }
  | { kind: "ready"; result: Extract<HealthReadyResult, { ok: true }>; checkedAt: string }
  | { kind: "error"; result: Extract<HealthReadyResult, { ok: false }>; checkedAt: string };

function formatCheckedAt(date: Date): string {
  return date.toLocaleTimeString([], {
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
}

export function HealthStatusCard() {
  const [state, setState] = useState<StatusViewState>({ kind: "loading" });
  const [isRefreshing, setIsRefreshing] = useState(false);

  const loadHealth = useCallback(async (signal?: AbortSignal) => {
    setIsRefreshing(true);
    const result = await fetchHealthReady(undefined, signal);
    if (signal?.aborted) {
      return;
    }

    const checkedAt = formatCheckedAt(new Date());
    if (result.ok) {
      setState({ kind: "ready", result, checkedAt });
    } else {
      setState({ kind: "error", result, checkedAt });
    }
    setIsRefreshing(false);
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    void loadHealth(controller.signal);

    return () => {
      controller.abort();
    };
  }, [loadHealth]);

  const handleRefresh = () => {
    void loadHealth();
  };

  return (
    <section
      aria-live="polite"
      className="rounded-xl border border-border bg-background p-6 shadow-xs"
    >
      <div className="flex flex-col gap-4 border-b border-border pb-5 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="text-xl font-semibold tracking-tight text-foreground sm:text-2xl">
            System Readiness Status
          </h1>
          <p className="mt-1 text-sm text-slate-600">
            Live check of FastAPI backend and PostgreSQL 16 connectivity.
          </p>
        </div>

        <div className="flex items-center gap-3">
          {state.kind === "loading" && (
            <span className="inline-flex items-center gap-2 rounded-full border border-border bg-muted px-3 py-1 text-xs font-medium text-slate-700">
              <span className="h-2 w-2 animate-pulse rounded-full bg-slate-400" />
              Checking...
            </span>
          )}

          {state.kind === "ready" && (
            <span className="inline-flex items-center gap-2 rounded-full border border-emerald-200 bg-emerald-50 px-3 py-1 text-xs font-semibold text-success">
              <span className="h-2 w-2 rounded-full bg-emerald-600" />
              Operational
            </span>
          )}

          {state.kind === "error" && (
            <span className="inline-flex items-center gap-2 rounded-full border border-red-200 bg-red-50 px-3 py-1 text-xs font-semibold text-danger">
              <span className="h-2 w-2 rounded-full bg-red-600" />
              Degraded
            </span>
          )}

          <button
            type="button"
            onClick={handleRefresh}
            disabled={isRefreshing}
            className="inline-flex items-center justify-center rounded-lg bg-primary px-3.5 py-2 text-xs font-medium text-primary-foreground transition-opacity hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-50"
          >
            {isRefreshing ? "Refreshing..." : "Refresh"}
          </button>
        </div>
      </div>

      {state.kind === "loading" && (
        <div className="mt-6 grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          {["API Status", "Database", "Organization", "Base Currency"].map((label) => (
            <div key={label} className="rounded-lg border border-border bg-muted p-4">
              <p className="text-xs font-medium uppercase tracking-wide text-slate-500">{label}</p>
              <div className="mt-2 h-6 w-24 animate-pulse rounded bg-slate-200" />
            </div>
          ))}
        </div>
      )}

      {state.kind === "ready" && (
        <>
          <dl className="mt-6 grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            <div className="rounded-lg border border-emerald-200 bg-emerald-50/50 p-4">
              <dt className="text-xs font-medium uppercase tracking-wide text-slate-600">
                API Status
              </dt>
              <dd className="mt-1.5 font-mono text-lg font-semibold uppercase text-success">
                {state.result.data.status}
              </dd>
            </div>

            <div className="rounded-lg border border-emerald-200 bg-emerald-50/50 p-4">
              <dt className="text-xs font-medium uppercase tracking-wide text-slate-600">
                Database
              </dt>
              <dd className="mt-1.5 font-mono text-lg font-semibold uppercase text-success">
                {state.result.data.db}
              </dd>
            </div>

            <div className="rounded-lg border border-border bg-muted p-4">
              <dt className="text-xs font-medium uppercase tracking-wide text-slate-600">
                Organization
              </dt>
              <dd className="mt-1.5 text-lg font-semibold text-foreground">
                {state.result.data.org_name}
              </dd>
            </div>

            <div className="rounded-lg border border-border bg-muted p-4">
              <dt className="text-xs font-medium uppercase tracking-wide text-slate-600">
                Base Currency
              </dt>
              <dd className="mt-1.5 font-mono text-lg font-semibold text-foreground">
                {state.result.data.base_currency}
              </dd>
            </div>
          </dl>

          <p className="mt-5 text-xs text-slate-500">
            Last verified at <span className="font-mono">{state.checkedAt}</span> (HTTP{" "}
            {state.result.status}).
          </p>
        </>
      )}

      {state.kind === "error" && (
        <div
          role="alert"
          className="mt-6 rounded-lg border border-red-200 bg-red-50 p-4 text-sm text-danger"
        >
          <p className="font-semibold">
            Health check failed{state.result.status ? ` (HTTP ${state.result.status})` : ""}
          </p>
          <p className="mt-1 text-red-800">{state.result.message}</p>
          <p className="mt-2 font-mono text-xs text-red-700">
            Code: {state.result.code} · Checked at {state.checkedAt}
          </p>
        </div>
      )}
    </section>
  );
}
