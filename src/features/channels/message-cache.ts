import { replaceEqualDeep, type InfiniteData } from "@tanstack/react-query";
import type { CursorPage } from "../../types/api";
import type { ChannelMessage } from "./types";

// Keep the server's current total separate from the highest live total for this cached message.
// A REST correction (for example after retention) must not be mistaken for an older WS snapshot.
export type CachedChannelMessage = ChannelMessage & { liveObservationCount?: number };
type History = InfiniteData<CursorPage<CachedChannelMessage>>;

export const messageObservationCount = (message: CachedChannelMessage) =>
  Math.max(message.observationCount ?? 0, message.liveObservationCount ?? 0);

const liveCount = (message: CachedChannelMessage) =>
  Math.max(message.liveObservationCount ?? 0, message.observationCount ?? 1);

export function asLiveMessage(message: ChannelMessage): CachedChannelMessage {
  return { ...message, liveObservationCount: liveCount(message) };
}

// Repeated observations neither add messages nor increment a server-reported total.
export function mergeMessageCount(previous: CachedChannelMessage, incoming: CachedChannelMessage): CachedChannelMessage {
  const count = Math.max(previous.liveObservationCount ?? 0, liveCount(incoming));
  return count === previous.liveObservationCount ? previous : { ...previous, liveObservationCount: count };
}

export function mergeLiveMessages(old: History | undefined, messages: CachedChannelMessage[]): History | undefined {
  if (!old || !old.pages.length) return old;
  const incoming = new Map<string, CachedChannelMessage>();
  for (const message of messages) {
    const previous = incoming.get(message.packetHash);
    incoming.set(message.packetHash, previous ? mergeMessageCount(previous, message) : asLiveMessage(message));
  }
  const known = new Set<string>();
  const pages = old.pages.map(page => {
    const items = page.items.map(message => {
      known.add(message.packetHash);
      const live = incoming.get(message.packetHash);
      return live ? mergeMessageCount(message, live) : message;
    });
    return items.some((item, index) => item !== page.items[index]) ? { ...page, items } : page;
  });
  const added = [...incoming.values()].filter(message => !known.has(message.packetHash));
  if (added.length) pages[0] = { ...pages[0]!, items: [...pages[0]!.items, ...added] };
  return pages.some((page, index) => page !== old.pages[index]) ? { ...old, pages } : old;
}

// Keep only live watermarks for messages still present in the new cursor chain. Query owns page
// membership; REST remains authoritative for its own totals, IDs and receipt order.
export function preserveMessageCounts(previous: unknown, incoming: unknown): History {
  const old = previous as History | undefined;
  const next = incoming as History;
  if (!old || old === next) return next;
  const counts = new Map<string, number>();
  for (const page of old.pages) for (const message of page.items) {
    if (message.liveObservationCount !== undefined) counts.set(message.packetHash, Math.max(counts.get(message.packetHash) ?? 0, message.liveObservationCount));
  }
  if (!counts.size) return replaceEqualDeep(old, next);
  const pages = next.pages.map(page => {
    const items = page.items.map(message => {
      const count = counts.get(message.packetHash) ?? 0;
      return count > (message.liveObservationCount ?? 0) ? { ...message, liveObservationCount: count } : message;
    });
    return items.some((message, index) => message !== page.items[index]) ? { ...page, items } : page;
  });
  return replaceEqualDeep(old, { ...next, pages });
}
