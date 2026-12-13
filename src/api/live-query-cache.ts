import type { InfiniteData, QueryClient, QueryKey } from "@tanstack/react-query";
import { LIVE_BUFFER_CAP } from "../lib/constants";
import { isRateLimited, subscribeRateLimit } from "./rate-limit";
import { patchNodePages, upsertNodePages } from "../features/nodes/node-updates";
import type { NodeSummary } from "../features/nodes/types";
import type { CursorPage } from "../types/api";
import type { WsNodeUpdate } from "../types/ws";

const LIVE_LISTS = new Set(["nodes", "map-nodes", "observer-directory", "channels", "channel-messages"]);
const liveList = (key: QueryKey) => typeof key[0] === "string" && LIVE_LISTS.has(key[0]);

type NodeEvent = { data: WsNodeUpdate["data"]; heardAt: number };
type NodeHistory = InfiniteData<CursorPage<NodeSummary>>;
type PendingNodes = { key: QueryKey; events: Map<string, NodeEvent>; overflow: boolean };

function patchNodeList(client: QueryClient, key: QueryKey, event: NodeEvent) {
  const old = client.getQueryData<NodeHistory>(key);
  const next = key[0] === "map-nodes"
    ? upsertNodePages(old, event.data)
    : patchNodePages(old, event.data, event.heardAt);
  if (next !== old) client.setQueryData(key, next);
}

// Map, mesh graph and filtered node tables consume live updates through the same QueryClient.
export function applyLiveNodeUpdate(client: QueryClient, regionKey: string, data: WsNodeUpdate["data"], remember?: (hash: string, key: QueryKey, event: NodeEvent) => void) {
  const event = { data, heardAt: Date.now() };
  const queries = client.getQueryCache().findAll({
    type: "active",
    predicate: q => (q.queryKey[0] === "nodes" || q.queryKey[0] === "map-nodes") && q.queryKey[1] === regionKey,
  });
  for (const query of queries) {
    if (query.state.fetchStatus !== "idle") remember?.(query.queryHash, query.queryKey, event);
    patchNodeList(client, query.queryKey, event);
  }
  void markLiveNodeListsStale(client, "inactive");
  // Detail panels may be open on any tab, not just Nodes or Map.
  void client.invalidateQueries({ queryKey: ["node", data.nodeId], exact: true }, { cancelRefetch: false });
}

// A page fetch may have captured the cache before an advert arrived. Replay only those adverts
// after it settles; Query still owns the pages and fetch lifecycle.
export function createLiveNodeCacheBridge(client: QueryClient, regionKey: string) {
  const pending = new Map<string, PendingNodes>();
  const cache = client.getQueryCache();
  function flush(hash: string) {
    const queued = pending.get(hash);
    if (!queued) return;
    const query = cache.get(hash);
    if (!query) { pending.delete(hash); return; }
    if (query.state.fetchStatus !== "idle") return;
    if (queued.overflow && query.isActive() && isRateLimited()) return;
    pending.delete(hash);
    if (query.isActive() && query.state.data !== undefined) {
      for (const event of queued.events.values()) patchNodeList(client, queued.key, event);
    }
    if (queued.overflow || !query.isActive() || query.state.data === undefined) {
      void client.invalidateQueries({ queryKey: queued.key, exact: true, refetchType: queued.overflow && query.isActive() ? "active" : "none" });
    }
  }
  const unsubscribe = cache.subscribe(event => {
    if (event.type === "removed") pending.delete(event.query.queryHash);
    else if (event.type === "updated" || event.type === "observerRemoved") flush(event.query.queryHash);
  });
  const offRateLimit = subscribeRateLimit(() => {
    if (!isRateLimited()) for (const hash of pending.keys()) flush(hash);
  });
  return {
    onNodeUpdate(data: WsNodeUpdate["data"]) {
      applyLiveNodeUpdate(client, regionKey, data, (hash, key, event) => {
        let queued = pending.get(hash);
        if (!queued) { queued = { key, events: new Map(), overflow: false }; pending.set(hash, queued); }
        const previous = queued.events.get(data.nodeId);
        if (!previous && queued.events.size >= LIVE_BUFFER_CAP) { queued.overflow = true; return; }
        queued.events.set(data.nodeId, previous
          ? { data: { ...previous.data, ...data, name: data.name || previous.data.name }, heardAt: event.heardAt }
          : event);
      });
    },
    dispose() {
      unsubscribe();
      offRateLimit();
      for (const queued of pending.values()) void client.invalidateQueries({ queryKey: queued.key, exact: true, refetchType: "none" });
      pending.clear();
    },
  };
}

// The packet view owns head reconciliation. Replaying all of its retained pages on a lag notice
// would both duplicate that recovery and consume the shared request budget.
export function recoverLiveLists(client: QueryClient) {
  return client.invalidateQueries({ predicate: q => liveList(q.queryKey) });
}

// Non-live resources missed no WebSocket events; refresh their active observers on visibility resume.
// Live lists wait for the reconnect's lag notice, which also handles ordinary network outages.
export function refreshAfterVisibilityPause(client: QueryClient) {
  return client.invalidateQueries({
    predicate: q => !liveList(q.queryKey) &&
      !["packets", "packet-recovery", "runtime-themes"].includes(String(q.queryKey[0])),
  });
}

export function markDepartedRegionStale(client: QueryClient, regionKey: string) {
  return client.invalidateQueries({
    refetchType: "none",
    predicate: ({ queryKey: key }) =>
      (["nodes", "map-nodes", "channels"].includes(String(key[0])) && key[1] === regionKey) ||
      (["observer-directory", "channel-messages"].includes(String(key[0])) && key[2] === regionKey),
  });
}

// The bridge patches active rows. Inactive filter variants cannot safely infer membership
// from an advert, and an unsubscribed region can miss events altogether. Mark those snapshots
// stale without issuing a potentially enormous multi-page refetch from the WebSocket callback.
export function markLiveNodeListsStale(client: QueryClient, type: "all" | "inactive", regionKey?: string) {
  return client.invalidateQueries({
    type,
    refetchType: "none",
    predicate: ({ queryKey }) =>
      (queryKey[0] === "nodes" || queryKey[0] === "map-nodes") &&
      (regionKey === undefined || queryKey[1] === regionKey),
  });
}
