import { useMemo } from "react";
import type { NodeSummary, NodeNeighbor } from "../nodes/types";
import type { NeighborLinesMode } from "./types";
import { nodesToFeatureCollection, filterByNodeType, filterByPoller, buildMapNeighborScene } from "./node-geojson";
import { buildLiveNodeIndex, idleDotTypes, withSelectedNode } from "./live-map";

export interface MapSceneInput {
  nodes: NodeSummary[];
  labels: Map<string, { text: string; old: boolean }>;
  typeFilter: string;
  pollersOnly: boolean;
  live: boolean;
  mode: NeighborLinesMode;
  selectedId: string | null;
  neighbors: NodeNeighbor[] | undefined;
  now: number;
}

export type NodeCollection = ReturnType<typeof nodesToFeatureCollection>;

// No duplicate feature IDs across the two sources. Partition before clustering
// rather than draw a duplicate overlay on top of a misleading cluster count.
export function partitionNodes(data: NodeCollection, ids: ReadonlySet<string>) {
  const focus: NodeCollection = { type: "FeatureCollection", features: [] };
  if (!ids.size) return { ambient: data, focus };
  const ambient: NodeCollection = { type: "FeatureCollection", features: [] };
  for (const feature of data.features) {
    (ids.has(feature.properties.id) ? focus : ambient).features.push(feature);
  }
  return { ambient, focus };
}

export function useMapScene({ nodes, labels, typeFilter, pollersOnly, live, mode, selectedId, neighbors, now }: MapSceneInput) {
  const base = useMemo(() => nodesToFeatureCollection(nodes, labels), [nodes, labels]);
  const filtered = useMemo(() => filterByPoller(filterByNodeType(base, typeFilter), pollersOnly), [base, typeFilter, pollersOnly]);
  const visible = useMemo(() => live ? withSelectedNode(filtered, base, selectedId) : filtered, [filtered, base, live, selectedId]);
  const dotTypes = useMemo(() => idleDotTypes(typeFilter), [typeFilter]);
  const visibleIds = useMemo(() => new Set(visible.features
    .filter((f) => !live || f.properties.id === selectedId || dotTypes.includes(f.properties.nodeTypeName))
    .map((f) => f.properties.id)), [visible, live, selectedId, dotTypes]);
  const { edges, focusIds } = useMemo(
    () => buildMapNeighborScene(nodes, visibleIds, mode, selectedId, neighbors, now),
    [nodes, visibleIds, mode, selectedId, neighbors, now],
  );
  // Selection is independently visible even before the neighbor query resolves.
  // Live mode retains its dedicated dot/packet presentation.
  const focusKey = !live && selectedId && visibleIds.has(selectedId)
    ? JSON.stringify([...new Set([selectedId, ...(focusIds ?? [])])].sort()) : "[]";
  const { ambient, focus } = useMemo(
    () => partitionNodes(visible, new Set<string>(JSON.parse(focusKey))),
    [visible, focusKey],
  );
  const liveNodeIndex = useMemo(() => buildLiveNodeIndex(base), [base]);
  return { ambient, focus, edges, dotTypes, focusKey, dimAmbient: !live && !!focusIds?.length, liveNodeIndex };
}
