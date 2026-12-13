import { describe, expect, it, vi } from "vitest";
import { QueryClient, QueryObserver } from "@tanstack/react-query";
import { createLiveNodeCacheBridge, applyLiveNodeUpdate, markLiveNodeListsStale, recoverLiveLists, refreshAfterVisibilityPause } from "../../src/api/live-query-cache";

describe("live node cache invalidation", () => {
  it("patches the active shared map/graph cache without a MapView", async () => {
    const client = new QueryClient();
    const key = ["map-nodes", "YOW"];
    const rows = { pages: [{ items: [{ id: "n", name: "before" }], nextCursor: null, hasMore: false }], pageParams: [undefined] };
    client.setQueryData(key, rows);
    const queryFn = vi.fn(async () => rows);
    const unsubscribe = new QueryObserver(client, { queryKey: key, queryFn, staleTime: Infinity }).subscribe(() => {});
    try {
      applyLiveNodeUpdate(client, "YOW", { nodeId: "n", name: "after" } as Parameters<typeof applyLiveNodeUpdate>[2]);
      expect(client.getQueryData(key)).toMatchObject({ pages: [{ items: [{ name: "after" }] }] });
      expect(queryFn).not.toHaveBeenCalled();
    } finally { unsubscribe(); client.clear(); }
  });

  it("replays live node patches after an older in-flight response settles", async () => {
    const client = new QueryClient();
    const key = ["nodes", "YOW", "repeater"];
    const rows = { pages: [{ items: [{ id: "n", name: "before", lastSeen: 1 }], nextCursor: null, hasMore: false }], pageParams: [undefined] };
    client.setQueryData(key, rows);
    let resolve!: (value: typeof rows) => void;
    const queryFn = vi.fn(() => new Promise<typeof rows>(done => { resolve = done; }));
    const unsubscribe = new QueryObserver(client, { queryKey: key, queryFn, staleTime: Infinity }).subscribe(() => {});
    const bridge = createLiveNodeCacheBridge(client, "YOW");
    try {
      const request = client.fetchQuery({ queryKey: key, queryFn, staleTime: 0 });
      bridge.onNodeUpdate({ nodeId: "n", name: "after" } as Parameters<typeof applyLiveNodeUpdate>[2]);
      expect(client.getQueryData(key)).toMatchObject({ pages: [{ items: [{ name: "after" }] }] });
      resolve(rows);
      await request;
      expect(client.getQueryData(key)).toMatchObject({ pages: [{ items: [{ name: "after" }] }] });
      expect(queryFn).toHaveBeenCalledTimes(1);
    } finally { bridge.dispose(); unsubscribe(); client.clear(); }
  });

  it("separates live recovery from visibility refresh and never replays packet history", async () => {
    const client = new QueryClient();
    const keys = [["packets", "YOW"], ["channels", "YOW"], ["observer-directory", "api", "YOW"], ["map-nodes", "YOW"], ["server-info"]];
    for (const key of keys) client.setQueryData(key, []);
    await recoverLiveLists(client);
    expect(keys.map(key => client.getQueryState(key)?.isInvalidated)).toEqual([false, true, true, true, false]);
    await refreshAfterVisibilityPause(client);
    expect(keys.map(key => client.getQueryState(key)?.isInvalidated)).toEqual([false, true, true, true, true]);
    client.clear();
  });
  it("marks inactive list variants stale without fetching or discarding retained rows", async () => {
    const client = new QueryClient();
    const active = ["map-nodes", "YOW"];
    const inactive = ["nodes", "YOW", "repeater"];
    const unrelated = ["packets", "YOW"];
    const rows = { pages: [{ items: ["node"] }], pageParams: [undefined] };
    for (const key of [active, inactive, unrelated]) client.setQueryData(key, rows);
    const queryFn = vi.fn(async () => rows);
    const observer = new QueryObserver(client, { queryKey: active, queryFn, staleTime: Infinity });
    const unsubscribe = observer.subscribe(() => {});
    try {
      await markLiveNodeListsStale(client, "inactive");
      expect(client.getQueryState(inactive)?.isInvalidated).toBe(true);
      expect(client.getQueryState(active)?.isInvalidated).toBe(false);
      expect(client.getQueryState(unrelated)?.isInvalidated).toBe(false);
      expect(client.getQueryData(inactive)).toEqual(rows);
      expect(queryFn).not.toHaveBeenCalled();
    } finally { unsubscribe(); client.clear(); }
  });

  it("marks only the departed region when its subscription changes", async () => {
    const client = new QueryClient();
    for (const key of [["nodes", "YOW"], ["map-nodes", "YOW"], ["map-nodes", "YUL"]]) client.setQueryData(key, []);
    await markLiveNodeListsStale(client, "all", "YOW");
    expect(client.getQueryState(["nodes", "YOW"])?.isInvalidated).toBe(true);
    expect(client.getQueryState(["map-nodes", "YOW"])?.isInvalidated).toBe(true);
    expect(client.getQueryState(["map-nodes", "YUL"])?.isInvalidated).toBe(false);
    client.clear();
  });
});
