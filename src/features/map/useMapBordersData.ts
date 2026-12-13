import { useCallback } from "react";
import { useQueries } from "@tanstack/react-query";
import type { Feature, FeatureCollection, Polygon, MultiPolygon } from "geojson";
import { getIataBorder, type IataBorder } from "../../api/client";

export type BorderProps = { iata: string; [key: string]: unknown };
export type BorderFeatureCollection = FeatureCollection<Polygon | MultiPolygon, BorderProps>;

// Merge each IATA's border into one collection, dropping the ones with no border and stamping the
// IATA code onto every feature so the layer can style/label per region.
export function mergeBorders(entries: { iata: string; border: IataBorder | null }[]): BorderFeatureCollection {
  const features = entries.flatMap((e) =>
    e.border
      ? [{ ...e.border, properties: { ...(e.border.properties ?? {}), iata: e.iata } } as Feature<Polygon | MultiPolygon, BorderProps>]
      : [],
  );
  return { type: "FeatureCollection", features };
}

// Fetch the border for each active IATA (only while `enabled`), then merge into one collection.
// Treat geometry as fresh for an hour; missing borders can appear after an operator imports a snapshot.
export function useMapBordersData(iataCodes: string[], enabled: boolean): BorderFeatureCollection {
  // Query structurally shares the combined JSON-compatible geometry. No separate identity cache
  // is needed to prevent MapLibre from repainting when only fetch status changes.
  const combine = useCallback((results: readonly { data?: IataBorder | null }[]) =>
    mergeBorders(enabled ? iataCodes.map((iata, i) => ({ iata, border: results[i]?.data ?? null })) : []),
  [enabled, iataCodes]);
  return useQueries({
    combine,
    // Removing this view's subscriptions lets Query cancel unused reads without disrupting other views.
    queries: (enabled ? iataCodes : []).map((iata) => ({
      queryKey: ["iata-border", iata],
      queryFn: ({ signal }) => getIataBorder(iata, signal),
      staleTime: (query: { state: { data: unknown } }) => query.state.data ? 3_600_000 : 60_000,
    })),
  });

}
