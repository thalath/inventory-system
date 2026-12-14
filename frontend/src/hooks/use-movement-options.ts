"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import {
  fetchLocations,
  fetchProducts,
  withAutoRefresh,
  type LocationSummary,
  type ProductVariantOption,
} from "@/lib/api/client";

export interface FlattenedVariantOption extends ProductVariantOption {
  product_name: string;
  category: string | null;
}

export interface MovementOptionsState {
  isLoading: boolean;
  isRefreshing: boolean;
  error: string | null;
  locations: LocationSummary[];
  variants: FlattenedVariantOption[];
  refreshOptions: () => Promise<void>;
}

function formatAttributes(attributes: Record<string, unknown>): string {
  const entries = Object.entries(attributes).filter(
    ([, val]) => val !== null && val !== undefined && String(val).trim() !== "",
  );
  if (entries.length === 0) {
    return "";
  }
  return entries.map(([key, val]) => `${key}: ${String(val)}`).join(", ");
}

export function formatVariantLabel(variant: FlattenedVariantOption): string {
  const attrs = formatAttributes(variant.attributes_json);
  return attrs
    ? `${variant.sku} — ${variant.product_name} (${attrs})`
    : `${variant.sku} — ${variant.product_name}`;
}

export function getLocationOnHand(
  variant: FlattenedVariantOption | undefined,
  locationId: string,
): number {
  if (!variant || !locationId) {
    return 0;
  }
  const match = variant.balances.find((bal) => bal.location_id === locationId);
  return match ? match.on_hand_qty : 0;
}

export function useMovementOptions(): MovementOptionsState {
  const [isLoading, setIsLoading] = useState(true);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [locations, setLocations] = useState<LocationSummary[]>([]);
  const [variants, setVariants] = useState<FlattenedVariantOption[]>([]);
  const hasLoadedRef = useRef(false);

  const loadOptions = useCallback(async () => {
    if (hasLoadedRef.current) {
      setIsRefreshing(true);
    } else {
      setIsLoading(true);
    }
    setError(null);

    const [locationsRes, productsRes] = await Promise.all([
      withAutoRefresh((token) => fetchLocations(token)),
      withAutoRefresh((token) => fetchProducts({ page: 1, pageSize: 200 }, token)),
    ]);

    if (!locationsRes.ok) {
      setError(locationsRes.message);
      setIsLoading(false);
      setIsRefreshing(false);
      return;
    }

    if (!productsRes.ok) {
      setError(productsRes.message);
      setIsLoading(false);
      setIsRefreshing(false);
      return;
    }

    const flattened: FlattenedVariantOption[] = [];
    for (const product of productsRes.data.items) {
      for (const variant of product.variants) {
        flattened.push({
          ...variant,
          product_name: product.name,
          category: product.category,
        });
      }
    }

    hasLoadedRef.current = true;
    setLocations(locationsRes.data.items);
    setVariants(flattened);
    setIsLoading(false);
    setIsRefreshing(false);
  }, []);

  useEffect(() => {
    void loadOptions();
  }, [loadOptions]);

  return useMemo(
    () => ({
      isLoading,
      isRefreshing,
      error,
      locations,
      variants,
      refreshOptions: loadOptions,
    }),
    [isLoading, isRefreshing, error, locations, variants, loadOptions],
  );
}
