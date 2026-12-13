import { queryOptions } from "@tanstack/react-query";
import { getIatas, getNode, getNodeNeighbors, getObserver, getObserverActivity, getObserverTelemetry, getServerInfo } from "./client";

// A resource has one cache identity and transport. Views may override freshness, polling and retry
// options without creating a second copy of the resource in the cache.
// The small, instance-wide bootstrap reads intentionally finish to warm the cache for the next view.
export const serverInfoQuery = () => queryOptions({
  queryKey: ["server-info"] as const,
  queryFn: () => getServerInfo(),
  staleTime: 60_000,
});

export const iatasQuery = () => queryOptions({
  queryKey: ["iatas"] as const,
  queryFn: () => getIatas(),
  staleTime: 60_000,
});

export const observerQuery = (id: string | null | undefined) => queryOptions({
  queryKey: ["observer", id] as const,
  queryFn: ({ signal }) => getObserver(id!, signal),
  staleTime: 30_000,
});

// Key on the actual API window and bucket width, not the view's range label.
export const observerActivityQuery = (id: string | null, range: string, interval: string, until?: number) => queryOptions({
  queryKey: ["observer-activity", id, range, interval, until] as const,
  queryFn: ({ signal }) => getObserverActivity(id!, range, interval, until, signal),
  staleTime: 30_000,
});

export const observerTelemetryQuery = (id: string | null, range: string, interval: string) => queryOptions({
  queryKey: ["observer-telemetry", id, range, interval] as const,
  queryFn: ({ signal }) => getObserverTelemetry(id!, range, interval, undefined, signal),
  staleTime: 30_000,
});

export const nodeQueryOptions = (id: string) => queryOptions({
  queryKey: ["node", id] as const,
  queryFn: ({ signal }) => getNode(id, signal),
  staleTime: 30_000,
});

export const nodeNeighborsQuery = (id: string | null | undefined) => queryOptions({
  queryKey: ["node-neighbors", id] as const,
  queryFn: ({ signal }) => getNodeNeighbors(id!, signal),
  staleTime: 30_000,
});
