import { useEffect } from "react";
import { useQueryClient, type InfiniteData } from "@tanstack/react-query";
import type { WsManager } from "../../api/ws-manager";
import type { CursorPage } from "../../types/api";
import type { WsNodeUpdate } from "../../types/ws";
import type { NodeSummary } from "../nodes/types";
import { upsertNodePages } from "../nodes/node-updates";

type Cache = InfiniteData<CursorPage<NodeSummary>>;
type Update = WsNodeUpdate["data"];
const RECOVERY_MS = 30_000;
const MAX_PENDING = 10_000;

// QueryClient is the only persistent server-data owner. Keep a short-lived
// queue only while an in-flight REST response could overwrite a live update.
export function useMapCacheSync(
  manager: WsManager | undefined,
  iatas: string[] | undefined,
  regionKey: string,
  enabled: boolean,
): void {
  const client = useQueryClient();
  useEffect(() => {
    if (!enabled || !manager) return;
    const queryKey = ["map-nodes", regionKey] as const;
    const scope = iatas ? new Set(iatas) : null;
    let pending: Update[] = [];
    let recovery: ReturnType<typeof setTimeout> | undefined;
    let lastRecovery = -Infinity;

    const apply = (updates: Update[]) => {
      const old = client.getQueryData<Cache>(queryKey);
      if (!old) return;
      let next = old;
      for (const data of updates) next = upsertNodePages(next, data) ?? next;
      if (next !== old) client.setQueryData<Cache>(queryKey, next);
    };
    const flush = () => {
      if (!pending.length || client.getQueryState(queryKey)?.fetchStatus !== "idle"
        || !client.getQueryData(queryKey)) return;
      const batch = pending;
      pending = [];
      apply(batch);
    };
    const scheduleRecovery = () => {
      if (recovery !== undefined) return;
      recovery = setTimeout(() => {
        recovery = undefined;
        if (client.getQueryState(queryKey)?.fetchStatus === "fetching") {
          scheduleRecovery();
          return;
        }
        lastRecovery = Date.now();
        void client.invalidateQueries({ queryKey, exact: true, refetchType: "active" }, { cancelRefetch: false });
      }, Math.max(2_000, RECOVERY_MS - (Date.now() - lastRecovery)));
    };
    const unsubCache = client.getQueryCache().subscribe((event) => {
      if (event.type === "updated" && event.query.queryKey[0] === queryKey[0]
        && event.query.queryKey[1] === regionKey) flush();
    });
    const unsubNode = manager.onNodeUpdate((data) => {
      if (scope && !scope.has(data.iata) && !data.iatas?.some((entry) => scope.has(entry.iata))) return;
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
      if (recovery !== undefined) clearTimeout(recovery);
      // A region change/unmount can interrupt an in-flight reconciliation.
      // Invalidate only the old cache, without fetching an inactive region.
      if (pending.length || recovery !== undefined) {
        void client.invalidateQueries({ queryKey, exact: true, refetchType: "none" });
      }
    };
  }, [client, manager, iatas, regionKey, enabled]);
}
