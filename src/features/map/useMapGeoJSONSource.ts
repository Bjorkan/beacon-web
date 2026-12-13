import { useEffect, useRef } from "react";
import type { Map as MapLibreMap, GeoJSONSource, GeoJSONSourceSpecification } from "maplibre-gl";
import type { GeoJSON } from "geojson";

type SourceOptions = Omit<GeoJSONSourceSpecification, "type" | "data">;
const DEFAULT_OPTIONS: SourceOptions = {};

// A source has exactly one owner. A style swap creates a new source;
// a palette change or an unchanged projection does not reload its data.
export function useMapGeoJSONSource(
  mapRef: React.RefObject<MapLibreMap | null>,
  ready: boolean,
  id: string,
  data: GeoJSON,
  renderKey: string,
  options: SourceOptions = DEFAULT_OPTIONS,
): void {
  const applied = useRef<{ source: GeoJSONSource; data: GeoJSON } | null>(null);
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !ready) return;
    let source = map.getSource(id) as GeoJSONSource | undefined;
    if (!source) {
      map.addSource(id, { ...options, type: "geojson", data });
      source = map.getSource(id) as GeoJSONSource | undefined;
    } else if (applied.current?.source !== source || applied.current.data !== data) {
      void source.setData(data);
    }
    if (source) applied.current = { source, data };
  }, [mapRef, ready, id, data, renderKey, options]);
}
