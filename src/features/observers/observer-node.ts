import { useQuery, queryOptions, type QueryClient } from "@tanstack/react-query";
import { observerQuery } from "../../api/queries";
import { resolveObserverNode } from "../atlas/atlas";

// The radio public key identifies the lookup, independent of observer ID or consumer.
export const observerRadioNodeQuery = (publicKey: string | null | undefined) => queryOptions({
  queryKey: ["observer-radio-node", publicKey?.toLowerCase() ?? null] as const,
  queryFn: ({ signal, queryKey }) => resolveObserverNode({ publicKey: queryKey[1] ?? "" }, signal),
  staleTime: 300_000,
});

export async function fetchObserverNode(client: QueryClient, id: string) {
  const observer = await client.fetchQuery({ ...observerQuery(id), retry: false });
  if (!observer.publicKey) return null;
  // A click waits on this; a failure falls back to the dashboard without retries.
  return client.fetchQuery({ ...observerRadioNodeQuery(observer.publicKey), retry: false });
}

export function useObserverNode(id: string | null) {
  const observer = useQuery({ ...observerQuery(id), enabled: !!id, retry: false, staleTime: 300_000 });
  const publicKey = observer.data?.publicKey;
  return useQuery({ ...observerRadioNodeQuery(publicKey), enabled: !!id && !!publicKey, retry: false, refetchOnWindowFocus: false });
}
