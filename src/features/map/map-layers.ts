import type { Map as MapLibreMap, LayerSpecification } from "maplibre-gl";
import {
  IATA_BORDERS_FILL_LAYER_ID, IATA_BORDERS_LINE_LAYER_ID,
  LIVE_DOTS_LAYER_ID, NEIGHBORS_LINE_LAYER_ID, NODES_SELECTED_LAYER_ID,
  NODES_CLUSTER_LAYER_ID, NODES_TELEMETRY_LAYER_ID,
  NODES_POINT_LAYER_ID, FOCUS_SELECTED_LAYER_ID, FOCUS_TELEMETRY_LAYER_ID,
  FOCUS_POINT_LAYER_ID, PACKET_FLOW_TRAIL_LAYER_ID, LIVE_LIT_LABEL_LAYER_ID,
  LIVE_LIT_ICON_LAYER_ID, PACKET_FLOW_DOT_HALO_LAYER_ID, PACKET_FLOW_DOT_LAYER_ID,
} from "./types";

// One bottom-to-top contract, independent of effect order and source recreation.
// Dynamic spiderfy layers are owned by the spiderfy adapter, not this stack.
export const MAP_LAYER_ORDER: readonly string[] = [
  IATA_BORDERS_FILL_LAYER_ID, IATA_BORDERS_LINE_LAYER_ID,
  LIVE_DOTS_LAYER_ID, NEIGHBORS_LINE_LAYER_ID, NODES_SELECTED_LAYER_ID,
  NODES_CLUSTER_LAYER_ID, NODES_TELEMETRY_LAYER_ID, NODES_POINT_LAYER_ID,
  FOCUS_SELECTED_LAYER_ID, FOCUS_TELEMETRY_LAYER_ID, FOCUS_POINT_LAYER_ID,
  PACKET_FLOW_TRAIL_LAYER_ID, LIVE_LIT_LABEL_LAYER_ID, LIVE_LIT_ICON_LAYER_ID,
  PACKET_FLOW_DOT_HALO_LAYER_ID, PACKET_FLOW_DOT_LAYER_ID,
];

export function addMapLayer(map: MapLibreMap, layer: LayerSpecification): void {
  if (map.getLayer(layer.id)) return;
  const rank = MAP_LAYER_ORDER.indexOf(layer.id);
  if (rank === -1) throw new Error(`Unregistered map layer: ${layer.id}`);
  const before = MAP_LAYER_ORDER.slice(rank + 1).find((id) => map.getLayer(id));
  map.addLayer(layer, before);
}
