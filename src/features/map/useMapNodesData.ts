import { mapNodesKey } from "./map-query-keys";
import { useMapCacheSync } from "./useMapCacheSync";
import type { WsManager } from "../../api/ws-manager";
import { useInfinitePages } from "../../hooks/useInfinitePages";
import { getNodesPage } from "../../api/client";
import { NODE_REGION_PAGE_SIZE } from "../../lib/constants";
import type { NodeSummary } from "../nodes/types";

const nodeId = (n: NodeSummary) => n.id;

// Page the selected region's nodes in big batches for the map, so the canvas fills batch by batch
// instead of waiting for one big response. Thin wrapper over the shared useInfinitePages (which owns
// the auto-chain, dedup, and error handling). WS updates keep nodes live; a paced refresh reconciles topology and missed events.
export function useMapNodesData(selectedIatas: string[] | undefined, regionKey: string, opts?: { enabled?: boolean; wsManager?: WsManager; selectedNodeId?: string | null }) {
  const { items, loadedCount, isPaging, isError } = useInfinitePages<NodeSummary>({
    queryKey: mapNodesKey(regionKey),
    // Always request neighborIds (just UUIDs) so the neighbor-lines toggle is a pure client-side
    // render switch over already-loaded data — no refetch when toggling.
    queryFn: (page, signal) => getNodesPage(selectedIatas, { cursor: page?.cursor, pageCursor: page?.pageCursor, neighbors: true, limit: NODE_REGION_PAGE_SIZE }, signal),
    getId: nodeId,
    enabled: opts?.enabled,
    staleTime: 300_000,
    paceAllPages: true,
  });
  useMapCacheSync(opts?.wsManager, selectedIatas, regionKey, opts?.enabled !== false, opts?.selectedNodeId ?? null);
  return { nodes: items, loadedCount, isPaging, isError };
}
