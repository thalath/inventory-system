"use client";

import {
  formatVariantLabel,
  getLocationOnHand,
  type FlattenedVariantOption,
} from "@/hooks/use-movement-options";
import type { LocationSummary } from "@/lib/api/client";
import { displayCost } from "@/lib/mwa";

export interface MovementSelectorFieldsProps {
  locations: readonly LocationSummary[];
  variants: readonly FlattenedVariantOption[];
  locationId: string;
  variantId: string;
  locationLabel?: string;
  disabled?: boolean;
  onLocationChange: (locationId: string) => void;
  onVariantChange: (variantId: string) => void;
}

export function MovementSelectorFields({
  locations,
  variants,
  locationId,
  variantId,
  locationLabel = "Location",
  disabled = false,
  onLocationChange,
  onVariantChange,
}: MovementSelectorFieldsProps) {
  const selectedVariant = variants.find((v) => v.id === variantId);
  const selectedLocation = locations.find((l) => l.id === locationId);
  const locationOnHand = getLocationOnHand(selectedVariant, locationId);

  return (
    <div className="space-y-4">
      <div className="grid gap-4 sm:grid-cols-2">
        <div>
          <label
            htmlFor="movement-location"
            className="block text-sm font-medium text-slate-700"
          >
            {locationLabel}
          </label>
          <select
            id="movement-location"
            value={locationId}
            disabled={disabled || locations.length === 0}
            onChange={(event) => onLocationChange(event.target.value)}
            className="mt-1.5 block w-full rounded-lg border border-border bg-background px-3 py-2 text-sm text-foreground focus:border-primary focus:outline-none disabled:opacity-60"
          >
            {locations.length === 0 ? (
              <option value="">No active locations</option>
            ) : (
              locations.map((loc) => (
                <option key={loc.id} value={loc.id}>
                  {loc.code} — {loc.name}
                </option>
              ))
            )}
          </select>
        </div>

        <div>
          <label
            htmlFor="movement-variant"
            className="block text-sm font-medium text-slate-700"
          >
            SKU Variant
          </label>
          <select
            id="movement-variant"
            value={variantId}
            disabled={disabled || variants.length === 0}
            onChange={(event) => onVariantChange(event.target.value)}
            className="mt-1.5 block w-full rounded-lg border border-border bg-background px-3 py-2 text-sm text-foreground focus:border-primary focus:outline-none disabled:opacity-60"
          >
            {variants.length === 0 ? (
              <option value="">No active SKU variants</option>
            ) : (
              variants.map((variant) => (
                <option key={variant.id} value={variant.id}>
                  {formatVariantLabel(variant)}
                </option>
              ))
            )}
          </select>
        </div>
      </div>

      {selectedVariant && (
        <dl className="grid gap-3 rounded-lg border border-border bg-muted p-4 sm:grid-cols-3">
          <div>
            <dt className="text-xs font-medium uppercase tracking-wide text-slate-500">
              On Hand ({selectedLocation ? selectedLocation.code : "Selected"})
            </dt>
            <dd
              className={`mt-1 font-mono text-base font-semibold ${
                locationOnHand < 0 ? "text-danger" : "text-foreground"
              }`}
            >
              {locationOnHand} units
            </dd>
          </div>

          <div>
            <dt className="text-xs font-medium uppercase tracking-wide text-slate-500">
              Total Across Locations
            </dt>
            <dd className="mt-1 font-mono text-base font-semibold text-foreground">
              {selectedVariant.total_on_hand_qty} units
            </dd>
          </div>

          <div>
            <dt className="text-xs font-medium uppercase tracking-wide text-slate-500">
              Current MWA Unit Cost
            </dt>
            <dd className="mt-1 font-mono text-base font-semibold text-foreground">
              ${displayCost(selectedVariant.unit_cost, 2)}{" "}
              <span className="text-xs font-normal text-slate-500">
                (${displayCost(selectedVariant.unit_cost, 4)})
              </span>
            </dd>
          </div>
        </dl>
      )}
    </div>
  );
}
