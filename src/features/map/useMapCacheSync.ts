import { useEffect, useEffectEvent } from "react";
import { useQueryClient, focusManager, onlineManager, type InfiniteData } from "@tanstack/react-query";
import type { WsManager } from "../../api/ws-manager";
import type { CursorPage } from "../../types/api";
import type { WsNodeUpdate } from "../../types/ws";
import type { NodeSummary } from "../nodes/types";
import { mapNodesKey } from "./map-query-keys";
import { upsertNodePages } from "../nodes/node-updates";

type Cache = InfiniteData<CursorPage<NodeSummary>>;
type Update = WsNodeUpdate["data"];
const RECOVERY_MS = 30_000;
const MAX_PENDING = 10_000;
const TOPOLOGY_REFRESH_MS = 300_000;

// QueryClient is the only persistent server-data owner. Keep a short-lived
// queue only while an in-flight REST response could overwrite a live update.
export function useMapCacheSync(
  manager: WsManager | undefined,
  iatas: string[] | undefined,
  regionKey: string,
  enabled: boolean,
  selectedNodeId: string | null = null,
): void {
  const client = useQueryClient();
  const refreshSelected = useEffectEvent((data: Update) => {
    if (data.nodeId === selectedNodeId) void client.invalidateQueries({ queryKey: ["node", data.nodeId], exact: true }, { cancelRefetch: false });
  });
  useEffect(() => {
    if (!enabled || !manager) return;
    const queryKey = mapNodesKey(regionKey);
    const scope = iatas ? new Set(iatas) : null;
    let pending: Update[] = [];
    let recovery: ReturnType<typeof setTimeout> | undefined;
    let lastRecovery = -Infinity;

    const apply = (updates: Update[]) => {
      const old = client.getQueryData<Cache>(queryKey);
      if (!old) return;
      let next = old;
      for (const data of updates) next = upsertNodePages(next, data) ?? next;
      // A live coordinate patch does not make the REST topology fresher.
      if (next !== old) client.setQueryData<Cache>(queryKey, next, { updatedAt: client.getQueryState(queryKey)?.dataUpdatedAt });
    };
    const flush = () => {
      if (!pending.length || client.getQueryState(queryKey)?.fetchStatus !== "idle"
        || !client.getQueryData(queryKey)) return;
      const batch = pending;
      pending = [];
      apply(batch);
    };
    const reconcile = () => {
      if (!focusManager.isFocused() || !onlineManager.isOnline()) return;
      if (client.getQueryState(queryKey)?.fetchStatus !== "idle") return;
      void client.invalidateQueries({ queryKey, exact: true, refetchType: "active" }, { cancelRefetch: false });
    };
    // TanStack resets a query observer’s refetchInterval timer after cache
    // writes. A busy WebSocket must not indefinitely postpone topology refresh.
    const topologyTimer = setInterval(reconcile, TOPOLOGY_REFRESH_MS);
    const scheduleRecovery = () => {
      if (recovery !== undefined) return;
      recovery = setTimeout(() => {
        recovery = undefined;
        if (client.getQueryState(queryKey)?.fetchStatus === "fetching") {
          scheduleRecovery();
          return;
        }
        lastRecovery = Date.now();
        reconcile();
      }, Math.max(2_000, RECOVERY_MS - (Date.now() - lastRecovery)));
    };
    const unsubCache = client.getQueryCache().subscribe((event) => {
      if (event.type === "updated" && event.query.queryKey[0] === queryKey[0]
        && event.query.queryKey[1] === regionKey) flush();
    });
    const unsubNode = manager.onNodeUpdate((data) => {
      if (scope && !scope.has(data.iata) && !data.iatas?.some((entry) => scope.has(entry.iata))) return;
      refreshSelected(data);
      if (!client.getQueryData(queryKey) || client.getQueryState(queryKey)?.fetchStatus !== "idle") {
        if (pending.length >= MAX_PENDING) {
          pending.shift();
          scheduleRecovery();
        }
        pending.push(data);
      } else {
        apply([data]);
      }
    });
    // The existing manager also sends a lag notice after reconnect.
    const unsubLag = manager.onLagged(scheduleRecovery);
    return () => {
      unsubNode();
      unsubLag();
      unsubCache();
      clearInterval(topologyTimer);
      if (recovery !== undefined) clearTimeout(recovery);
      // A region change/unmount can interrupt an in-flight reconciliation.
      // Invalidate only the old cache, without fetching an inactive region.
      if (pending.length || recovery !== undefined) {
        void client.invalidateQueries({ queryKey, exact: true, refetchType: "none" });
      }
    };
  }, [client, manager, iatas, regionKey, enabled]);
}
