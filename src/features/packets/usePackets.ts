import { useState, useEffect, useCallback, useMemo, useRef, useSyncExternalStore } from "react";
import { useInfiniteQuery, useQueryClient, hashKey, replaceEqualDeep, type InfiniteData } from "@tanstack/react-query";
import { getPackets } from "../../api/client";
import { isRateLimited, subscribeRateLimit } from "../../api/rate-limit";
import { fetchPage, nextPageParam } from "../../api/paging";
import { useRegion } from "../../hooks/useRegion";
import type { WsPacketObservation, WsLagged } from "../../types/ws";
import type { CursorPage, PacketSummary, PageParam } from "../../types/api";
import type { PacketServerFilter } from "./types";
import { LIVE_BUFFER_CAP } from "../../lib/constants";

// merge and deduplicate live + paginated packets

type PacketPage = CursorPage<PacketSummary> & { recoveredHead?: PacketSummary[] };
type PacketHistory = InfiniteData<PacketPage, PageParam<number> | undefined>;
const EMPTY_RECOVERED: PacketSummary[] = [];

type RecoveryState = { hash: string; running: boolean; queued: boolean; disposed: boolean };

function flattenPages(data: PacketHistory | undefined): PacketSummary[] {
  if (!data) return [];
  return data.pages.flatMap(p => p.recoveredHead?.length ? [...p.recoveredHead, ...p.items] : p.items);
}

// A fetchNextPage captures the previous pages before it starts. Keep recovered head entries
// if that same first page comes back, but not when an authoritative refetch replaces the chain.
function sharePacketHistory(previous: unknown, incoming: unknown): PacketHistory {
  const old = previous as PacketHistory | undefined;
  const next = incoming as PacketHistory;
  const first = old?.pages[0];
  const nextFirst = next.pages[0];
  if (first?.recoveredHead?.length && nextFirst && first.items === nextFirst.items && first.recoveredHead !== nextFirst.recoveredHead) {
    const known = new Set((nextFirst.recoveredHead ?? []).map(p => p.packetHash));
    const missing = first.recoveredHead.filter(p => !known.has(p.packetHash));
    if (missing.length) {
      const recoveredHead = dedup([...first.recoveredHead, ...(nextFirst.recoveredHead ?? [])]);
      return replaceEqualDeep(old, { ...next, pages: [{ ...nextFirst, recoveredHead }, ...next.pages.slice(1)] });
    }
  }
  return replaceEqualDeep(old, next);
}

function dedup(packets: PacketSummary[]): PacketSummary[] {
  const seen = new Set<string>();
  return packets.filter((p) => {
    if (seen.has(p.packetHash)) return false;
    seen.add(p.packetHash);
    return true;
  });
}

interface LiveSnapshot {
  buffer: readonly PacketSummary[];
  receivedCount: number;
  acknowledgedCount: number;
  observersByHash: ReadonlyMap<string, ReadonlySet<string>>;
}

// RAF batching avoids re-rendering on every WS message -- can be 50+/sec during floods

class LivePacketStore {
  private buffer: PacketSummary[] = [];
  private hashIndex = new Map<string, number>();
  private observersByHash = new Map<string, ReadonlySet<string>>();
  private observersDirty = false;
  private receivedCount = 0;
  private acknowledgedCount = 0;
  private snapshot: LiveSnapshot = { buffer: [], receivedCount: 0, acknowledgedCount: 0, observersByHash: new Map() };
  private listeners = new Set<() => void>();
  private rafId: number | null = null;
  // bumped by reset(), so work started for one region can tell it has been overtaken
  generation = 0;

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  getSnapshot = (): LiveSnapshot => {
    return this.snapshot;
  };

  private scheduleNotify(): void {
    if (this.rafId !== null) return;
    this.rafId = requestAnimationFrame(() => {
      this.rafId = null;
      this.publish();
    });
  }

  // Keep ingest mutable, but never mutate a Map or Set that was published to React. Copy the
  // outer map at most once per frame, and replace only the observer set that changed.
  private publish(): void {
    this.snapshot = {
      buffer: this.buffer,
      receivedCount: this.receivedCount,
      acknowledgedCount: this.acknowledgedCount,
      observersByHash: this.observersDirty ? new Map(this.observersByHash) : this.snapshot.observersByHash,
    };
    this.observersDirty = false;
    for (const listener of this.listeners) listener();
  }

  pushOrUpdate(summary: PacketSummary): void {
    if (summary.latestObserver) {
      const observers = this.observersByHash.get(summary.packetHash);
      if (!observers?.has(summary.latestObserver.id)) {
        this.observersByHash.set(summary.packetHash, new Set([...(observers ?? []), summary.latestObserver.id]));
        this.observersDirty = true;
      }
    }

    const existing = this.hashIndex.get(summary.packetHash);
    if (existing !== undefined) {
      // A WS message only knows its own heardAt, so widen the window rather than replacing it —
      // otherwise the expanded row's spread reads 0 for every re-heard packet.
      const prev = this.buffer[existing]!;
      this.buffer = [...this.buffer];
      this.buffer[existing] = {
        ...summary,
        firstHeardAt: Math.min(prev.firstHeardAt, summary.firstHeardAt),
        lastHeardAt: Math.max(prev.lastHeardAt, summary.lastHeardAt),
      };
    } else {
      this.receivedCount++;
      this.buffer = [summary, ...this.buffer];
      this.rebuildIndex();
      if (this.buffer.length > LIVE_BUFFER_CAP) {
        // This array is private until the next publication. Trim it before exposing the snapshot.
        const removed = this.buffer.splice(LIVE_BUFFER_CAP);
        for (const p of removed) {
          this.hashIndex.delete(p.packetHash);
          if (this.observersByHash.delete(p.packetHash)) this.observersDirty = true;
        }
      }
    }
    this.scheduleNotify();
  }

  has(packetHash: string): boolean {
    return this.hashIndex.has(packetHash);
  }

  private rebuildIndex(): void {
    this.hashIndex.clear();
    for (let i = 0; i < this.buffer.length; i++) {
      this.hashIndex.set(this.buffer[i]!.packetHash, i);
    }
  }

  acknowledge(): void {
    this.acknowledgedCount = this.receivedCount;
    this.publish();
  }

  reset(): void {
    if (this.rafId !== null) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
    this.generation++;
    this.buffer = [];
    this.hashIndex.clear();
    this.observersByHash.clear();
    this.observersDirty = false;
    this.receivedCount = 0;
    this.acknowledgedCount = 0;
    this.snapshot = { buffer: [], receivedCount: 0, acknowledgedCount: 0, observersByHash: new Map() };
  }
}

// combines live WS stream with paginated history

export function usePackets(frozen: boolean = false, serverFilter: PacketServerFilter | null = null) {
  const { iatas, regionKey, isResolved } = useRegion();
  const pending = isResolved === false;
  const queryClient = useQueryClient();
  const [store] = useState(() => new LivePacketStore());
  const [laggedCount, setLaggedCount] = useState(0);
  const recoveryHash = hashKey(["packet-recovery", regionKey, serverFilter]);
  const recovery = useRef<RecoveryState | null>(null);
  useEffect(() => {
    const state = { hash: recoveryHash, running: false, queued: false, disposed: false };
    recovery.current = state;
    return () => {
      state.disposed = true;
      // A recovery belongs to the view and filter that started it, not to the next view.
      void queryClient.cancelQueries({ predicate: query => query.queryHash === recoveryHash });
    };
  }, [queryClient, recoveryHash]);

  const [prevRegionKey, setPrevRegionKey] = useState(regionKey);
  const regionChanged = prevRegionKey !== regionKey;
  if (regionChanged) {
    setPrevRegionKey(regionKey);
    store.reset();
    setLaggedCount(0);
  }

  const { buffer: liveBuffer, receivedCount, acknowledgedCount, observersByHash } = useSyncExternalStore(
    store.subscribe,
    store.getSnapshot,
  );

  // While scrolled away from the top, render a latched buffer so live prepends don't shift the
  // view; the held packets reveal when the user returns to the top. Latched by holding the last
  // value (set-state-during-render, this file's pattern — cf. prevRegionKey above). The
  // regionChanged guard drops the latch so a region switch never shows the previous region.
  const [displayBuffer, setDisplayBuffer] = useState(liveBuffer);
  if ((!frozen || regionChanged) && displayBuffer !== liveBuffer) {
    setDisplayBuffer(liveBuffer);
  }

  const handlePacketObservation = useCallback(
    (data: WsPacketObservation["data"]) => {
      // the previous region's subscription can still deliver after the buffer reset
      if (iatas && !iatas.includes(data.observation.iata)) return;
      const summary: PacketSummary = {
        packetHash: data.packetHash,
        payloadType: data.packet.payloadType,
        payloadTypeName: data.packet.payloadTypeName,
        routeType: data.packet.routeType,
        routeTypeName: data.packet.routeTypeName,
        firstHeardAt: data.observation.heardAt,
        lastHeardAt: data.observation.heardAt,
        observationCount: data.packet.observationCount,
        scope: data.packet.scope,
        summary: data.packet.summary,
        latestObserver: {
          id: data.observation.observerId,
          displayName: data.observation.observerName,
          iata: data.observation.iata,
          pathLength: data.observation.pathLength,
          pathBytes: data.observation.pathBytes,
          // WS nulls these when the payload type carries no endpoint; the REST shape uses undefined
          resolvedSource: data.observation.resolvedSource ?? undefined,
          resolvedDestination: data.observation.resolvedDestination ?? undefined,
        },
      };

      store.pushOrUpdate(summary);
    },
    [store, iatas],
  );

  // A lag notice requests the head only. Coalesce notices arriving during the request into one
  // trailing recovery so a response started before the latest gap cannot silently cover it.
  const recoverHead = useCallback(
    async (): Promise<void> => {
      const state = recovery.current;
      if (pending || !state || state.hash !== recoveryHash || state.disposed) return;
      state.queued = true;
      if (state.running || isRateLimited()) return;
      state.running = true;
      try {
        while (state.queued && !state.disposed && !isRateLimited()) {
          state.queued = false;
          const key = serverFilter ? ["packets", regionKey, serverFilter] : ["packets", regionKey];
          const cached = queryClient.getQueryData<PacketHistory>(key);
          const generation = store.generation;
          const isCurrent = () => !state.disposed && store.generation === generation && !!queryClient.getQueryCache().find({ queryKey: key, exact: true })?.isActive();
          // Inactive filter variants cannot be reconciled from this head, even if the request fails.
          const active = hashKey(key);
          void queryClient.resetQueries({ queryKey: ["packets", regionKey], predicate: q => q.queryHash !== active && !q.isActive() });
          if (!isCurrent()) return;
          if (!cached?.pages.length) {
            await queryClient.resetQueries({ queryKey: key, exact: true });
            if (isRateLimited() && isCurrent()) state.queued = true;
            continue;
          }
          let newest: CursorPage<PacketSummary>;
          try {
            // A separate query fetches only the head, not every retained historical page.
            const recoveryKey = ["packet-recovery", regionKey, serverFilter] as const;
            // eslint-disable-next-line @tanstack/query/exhaustive-deps -- regionKey in recoveryKey encodes iatas and matches the cancellation key.
            newest = await queryClient.fetchQuery({
              queryKey: recoveryKey,
              queryFn: ({ signal }) => getPackets(iatas, { ...serverFilter }, signal),
              staleTime: 0,
              gcTime: 0,
              retry: false,
              networkMode: "always",
            });
          } catch {
            // Retry only when a shared cooldown actually blocked recovery, not on arbitrary errors.
            if (isRateLimited() && isCurrent()) state.queued = true;
            continue;
          }
          if (!isCurrent()) return;
          // A scroll fetch may have landed while the head was being recovered. Compare with the
          // current cache rather than discarding pages loaded after recovery started.
          const latestHistory = queryClient.getQueryData<PacketHistory>(key);
          const shown = new Set(flattenPages(latestHistory).map((p) => p.packetHash));
          const known = (p: PacketSummary) => shown.has(p.packetHash) || store.has(p.packetHash);
          // A packet heard after the outage can overlap the live buffer without bridging the gap
          // to retained REST history. Only a historical overlap proves a connection to that chain.
          if (latestHistory?.pages[0] && newest.items.some(p => shown.has(p.packetHash))) {
            const missing = newest.items.filter(p => !shown.has(p.packetHash));
            for (const p of [...missing].reverse()) if (!known(p)) store.pushOrUpdate(p);
            if (missing.length) queryClient.setQueryData<PacketHistory>(key, old => {
              if (!old?.pages[0]) return old;
              const first = old.pages[0];
              return { ...old, pages: [{ ...first, recoveredHead: dedup([...missing, ...(first.recoveredHead ?? [])]) }, ...old.pages.slice(1)] };
            });
          } else {
            // A non-overlapping head replaces the cursor chain; stop any old-chain fetch first.
            await queryClient.cancelQueries({ queryKey: key, exact: true });
            if (!isCurrent()) return;
            queryClient.setQueryData<PacketHistory>(key, { pages: [newest], pageParams: [undefined] });
          }
        }
      } finally {
        state.running = false;
      }
    },
    [queryClient, regionKey, serverFilter, iatas, store, pending, recoveryHash],
  );

  const handleLagged = useCallback(async (data: WsLagged) => {
    setLaggedCount(prev => prev + data.droppedCount);
    await recoverHead();
  }, [recoverHead]);

  useEffect(() => subscribeRateLimit(() => {
    if (recovery.current?.hash === recoveryHash && recovery.current.queued && !isRateLimited()) void recoverHead();
  }), [recoveryHash, recoverHead]);

  // The WS handler is down whenever this tab is unmounted, so cached history may hide a gap right
  // where the live buffer begins. Refresh the first page on mount and on a resolved region change
  // (including cached regions revisited in the same view). Filter changes alone reuse their cache.
  useEffect(() => {
    if (!pending) void queryClient.resetQueries({ queryKey: ["packets", regionKey], predicate: q => q.state.data !== undefined });
  }, [queryClient, regionKey, pending]);

  const dismissLagged = useCallback(() => setLaggedCount(0), []);

  const {
    data: history,
    fetchNextPage,
    hasNextPage,
    isFetching,
    isFetchingNextPage,
    isLoading,
    isError,
    refetch,
  // eslint-disable-next-line @tanstack/query/exhaustive-deps -- regionKey encodes iatas and matches the live recovery and reset keys.
  } = useInfiniteQuery({
    // The unfiltered key must stay 2-element so its cached entry survives filter toggling; the
    // lagged/mount resets above match both shapes by prefix.
    queryKey: serverFilter ? ["packets", regionKey, serverFilter] : ["packets", regionKey],
    // first load and every scroll page are the default 50; getPackets fills in the limit
    queryFn: ({ pageParam, signal }): Promise<PacketPage> =>
      fetchPage(pageParam, (page) => getPackets(iatas, { cursor: page?.cursor, pageCursor: page?.pageCursor, ...serverFilter }, signal)),
    getNextPageParam: nextPageParam,
    initialPageParam: undefined as PageParam<number> | undefined,
    staleTime: Infinity,
    enabled: !pending,
    structuralSharing: sharePacketHistory,
  });

  // Recovered REST packets remain in Query after the bounded live buffer evicts them. Hold just
  // the recovered prefix while scrolled away; older pages may still append normally.
  const historyHash = hashKey(serverFilter ? ["packets", regionKey, serverFilter] : ["packets", regionKey]);
  const firstItems = history?.pages[0]?.items;
  const recovered = history?.pages[0]?.recoveredHead ?? EMPTY_RECOVERED;
  const [heldRecovery, setHeldRecovery] = useState({ hash: historyHash, items: firstItems, recovered });
  const sameChain = heldRecovery.hash === historyHash && heldRecovery.items === firstItems;
  if (!sameChain || (!frozen && heldRecovery.recovered !== recovered)) setHeldRecovery({ hash: historyHash, items: firstItems, recovered });
  const visibleRecovered = frozen && sameChain ? heldRecovery.recovered : recovered;

  // Historical pages change much less often than live RAF publications. Deduplicate them once
  // per history change, then exclude only the hashes already present in the bounded live buffer.
  const historicalPackets = useMemo(() => dedup([...visibleRecovered, ...(history?.pages.flatMap(p => p.items) ?? [])]), [history, visibleRecovered]);
  const allPackets = useMemo(() => {
    if (!displayBuffer.length) return historicalPackets;
    const liveHashes = new Set(displayBuffer.map(p => p.packetHash));
    return [...displayBuffer, ...historicalPackets.filter(p => !liveHashes.has(p.packetHash))];
  }, [displayBuffer, historicalPackets]);

  const observerOptions = useMemo(() => {
    const map = new Map<string, string>();
    for (const p of allPackets) {
      if (p.latestObserver && !map.has(p.latestObserver.id)) {
        map.set(p.latestObserver.id, p.latestObserver.displayName ?? p.latestObserver.id.slice(0, 8));
      }
    }
    return Array.from(map.entries())
      .map(([id, name]) => ({ value: id, label: name }))
      .sort((a, b) => a.label.localeCompare(b.label));
  }, [allPackets]);

  // The bounded buffer length stops growing at capacity; count arrivals independently.
  const newPacketCount = receivedCount - acknowledgedCount;
  const loadOlder = useCallback(() => fetchNextPage({ cancelRefetch: false }), [fetchNextPage]);

  const acknowledgeNewPackets = useCallback(() => {
    store.acknowledge();
  }, [store]);

  return {
    allPackets,
    observerOptions,
    newPacketCount,
    acknowledgeNewPackets,
    fetchNextPage: loadOlder,
    hasNextPage: hasNextPage ?? false,
    isFetching,
    isFetchingNextPage,
    isLoading: isLoading || pending,
    isError,
    refetch,
    observersByHash,
    handlePacketObservation,
    handleLagged,
    laggedCount,
    dismissLagged,
  };
}
