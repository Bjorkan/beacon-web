import { describe, expect, it, vi } from "vitest";
import { act, renderHook } from "@testing-library/react";
import { QueryClient, QueryClientProvider, type InfiniteData } from "@tanstack/react-query";
import type { ReactNode } from "react";
import type { WsManager } from "../../../src/api/ws-manager";
import type { WsNodeUpdate } from "../../../src/types/ws";
import type { CursorPage } from "../../../src/types/api";
import type { NodeSummary } from "../../../src/features/nodes/types";
import { useMapCacheSync } from "../../../src/features/map/useMapCacheSync";

type Update = WsNodeUpdate["data"];
const key = ["map-nodes", "YOW"];
const node: NodeSummary = { id: "n", publicKey: "pk", name: "N", nodeType: 1, nodeTypeName: "repeater", lat: 45, lng: -75, iatas: [], knownNeighborCount: 0 };
const snapshot: InfiniteData<CursorPage<NodeSummary>> = { pages: [{ items: [node], nextCursor: null, hasMore: false }], pageParams: [undefined] };
const event: Update = { nodeId: "n", publicKey: "pk", name: "N", nodeType: 1, nodeTypeName: "repeater", iata: "YOW", iatas: [], isObserver: false, lat: 46 };

function setup() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } });
  let send: (data: Update) => void = () => {};
  let lag: () => void = () => {};
  const manager = {
    onNodeUpdate: (callback: typeof send) => { send = callback; return () => { send = () => {}; }; },
    onLagged: (callback: typeof lag) => { lag = callback; return () => { lag = () => {}; }; },
  } as unknown as WsManager;
  const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>;
  const hook = renderHook(() => useMapCacheSync(manager, ["YOW"], "YOW", true), { wrapper });
  return { client, hook, send: (data: Update) => send(data), lag: () => lag() };
}
describe("map cache synchronization", () => {
  it("replays live updates after the initial REST response and ignores other regions", async () => {
    const { client, hook, send } = setup();
    let finish!: (data: typeof snapshot) => void;
    const request = client.fetchQuery({ queryKey: key, queryFn: () => new Promise<typeof snapshot>((resolve) => { finish = resolve; }) });
    act(() => { send({ ...event, iata: "OTHER", lat: 99 }); send(event); });
    await act(async () => { finish(snapshot); await request; });
    expect(client.getQueryData<typeof snapshot>(key)?.pages[0]?.items[0]?.lat).toBe(46);
    act(() => send({ ...event, lat: 47, iata: "OTHER" }));
    expect(client.getQueryData<typeof snapshot>(key)?.pages[0]?.items[0]?.lat).toBe(46);
    hook.unmount();
    client.clear();
  });
  it("refreshes topology even while live updates keep arriving", () => {
    vi.useFakeTimers();
    const { client, hook, send } = setup();
    try {
      client.setQueryData(key, snapshot);
      const invalidate = vi.spyOn(client, "invalidateQueries");
      for (let i = 0; i < 10; i++) act(() => { send({ ...event, lat: 46 + i / 100 }); vi.advanceTimersByTime(30_000); });
      expect(invalidate).toHaveBeenCalledWith({ queryKey: key, exact: true, refetchType: "active" }, { cancelRefetch: false });
    } finally { hook.unmount(); client.clear(); vi.useRealTimers(); }
  });
  it("coalesces repeated lag notices into one exact cache invalidation", () => {
    vi.useFakeTimers();
    const { client, hook, lag } = setup();
    try {
      client.setQueryData(key, snapshot);
      const invalidate = vi.spyOn(client, "invalidateQueries");
      act(() => { lag(); lag(); vi.advanceTimersByTime(2_000); });
      expect(invalidate).toHaveBeenCalledTimes(1);
      expect(invalidate).toHaveBeenCalledWith({ queryKey: key, exact: true, refetchType: "active" }, { cancelRefetch: false });
    } finally { hook.unmount(); client.clear(); vi.useRealTimers(); }
  });
});
