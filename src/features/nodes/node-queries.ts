import { queryOptions } from "@tanstack/react-query";
import { getNodeNeighbors } from "../../api/client";

// The map and node detail panel share the same query, cache and cancellation.
export function nodeNeighborsOptions(id: string) {
  return queryOptions({
    queryKey: ["node-neighbors", id] as const,
    queryFn: ({ signal }) => getNodeNeighbors(id, signal),
    staleTime: 30_000,
  });
}
