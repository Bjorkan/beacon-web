import Spiderfy from "@nazka/map-gl-js-spiderfy";
import type { Map as MapLibreMap, ExpressionSpecification } from "maplibre-gl";
import { NODES_CLUSTER_LAYER_ID, SPIDERFY_MIN_ZOOM } from "./types";

// Keep the dependency-specific lifecycle in one adapter. The published v2
// public API queues its handlers until idle and unspiderfyAll cancels that
// registration. No access to private mapevents or dynamic leaf layer IDs.
export function attachSpiderfy(map: MapLibreMap, icon: ExpressionSpecification, onSelect: (id: string) => void): () => void {
  const spider = new Spiderfy(map, {
    forceSpiderifyMinZoom: SPIDERFY_MIN_ZOOM,
    closeOnLeafClick: false,
    onLeafClick: (feature) => {
      const id = feature.properties?.["id"];
      if (typeof id === "string") onSelect(id);
    },
    spiderLegsColor: getComputedStyle(document.documentElement).getPropertyValue("--palette-text-dim").trim() || "#5F5F65",
    spiderLegsWidth: 2,
    spiderLeavesLayout: { "icon-image": icon, "icon-size": 1, "icon-allow-overlap": true },
  });
  spider.applyTo(NODES_CLUSTER_LAYER_ID);
  return () => {
    try { spider.unspiderfyAll(); } catch { /* map already disposed */ }
  };
}
