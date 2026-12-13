import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useMutation, useQueryClient, queryOptions } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { me } from "../../api/auth";
import { ALERTS_KEY } from "../../hooks/useAlerts";
import { useFeatures, useFeaturesLoading } from "../../hooks/useFeatures";
import { sessionGeneration, useSession, useSessionGeneration, SESSION_KEY } from "../../hooks/useSession";
import type { SavedAtlas } from "./atlas";
import { ATLAS_LIMIT_FALLBACK } from "./atlas";
import { fromServer, mergeAtlas, OWNER_KEY, syncedMarker, toPut, type ObserverKeys, type ServerAtlas, type PutAtlas } from "./atlasSync";
import { useSavedAtlas } from "./useSavedAtlas";

type Change = (value: SavedAtlas) => SavedAtlas;

// Always read the current revision when adopting an account document. The private key also
// participates in session cache cleanup; do not retry an uncertain read or write automatically.
const atlasQuery = (id: string) => queryOptions({
  queryKey: ["me", "atlas", id] as const,
  queryFn: ({ signal }) => me.atlas(signal),
  staleTime: 0,
  gcTime: 0,
  retry: false,
  networkMode: "always" as const,
});

// The 409 body is {"error":{…},"current":{document}}.
const asDocument = (error: unknown): ServerAtlas | null =>
  (error as { body?: { current?: ServerAtlas } } | null)?.body?.current ?? null;
const setOwner = (userId: string) => {
  try { localStorage.setItem(OWNER_KEY, userId); } catch { /* storage blocked */ }
};
const markSynced = (userId: string) => {
  try { localStorage.setItem(syncedMarker(userId), String(Date.now())); } catch { /* storage blocked */ }
};
const isConflict = (error: unknown) => (error as { status?: unknown } | null)?.status === 409;
// The cap a refused save named, from the server's "at most N pins".
const refusedCap = (error: unknown): number | null => {
  const e = error as { status?: unknown; message?: unknown } | null;
  const m = e?.status === 422 && typeof e.message === "string" ? /^at most (\d+) pins$/.exec(e.message) : null;
  return m ? Number(m[1]) : null;
};

// The saved Atlas, kept on the account while signed in. Signed out it is the local hook, untouched.
export function useSyncedAtlas() {
  const { t } = useTranslation();
  const base = useSavedAtlas();
  // Read at send time like the rest: until /info answers, and on an older server, the Telemetry fields and a Poller view stay local.
  const { atlasTelemetry, atlas7d, atlasPoller, sensors } = useFeatures();
  const telemetry = useRef(atlasTelemetry);
  const sevenDay = useRef(atlas7d);
  const pollerView = useRef(atlasPoller);
  const sensorTiles = useRef(sensors);
  // Until /info answers nobody knows what the server stores, so the load holds its adoption and writes wait.
  const infoPending = useFeaturesLoading();
  const infoLoading = useRef(infoPending);
  const infoWaiters = useRef<(() => void)[]>([]);
  const infoKnown = useCallback(() => (infoLoading.current ? new Promise<void>((resolve) => { infoWaiters.current.push(resolve); }) : Promise.resolve()), []);
  const { user } = useSession();
  const userId = user?.id ?? null;
  const accountGeneration = useSessionGeneration();
  const [syncedFor, setSyncedFor] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  // The keys ref as the page reads it: a card needs its observer's key to find its alert target.
  const [observerKeys, setObserverKeys] = useState<ObserverKeys>({});
  const queryClient = useQueryClient();
  const generation = useRef(0);
  const owner = useRef<string | null>(null);
  const ownerGeneration = useRef(-1);
  const isCurrentOwner = useCallback((mine: number, id: string | null) => {
    const current = queryClient.getQueryData<{ id: string } | null>(SESSION_KEY);
    return generation.current === mine && owner.current === id && ownerGeneration.current === sessionGeneration(queryClient) && (current === undefined || (current?.id ?? null) === id);
  }, [queryClient]);
  const readAtlas = useCallback((id: string) => queryClient.fetchQuery(atlasQuery(id)), [queryClient]);
  // Query owns the HTTP mutation lifecycle; the domain queue below coalesces intermediate edits
  // and chooses the revision at send time. A mutation scope alone would send every stale edit.
  const { mutateAsync: saveAtlas } = useMutation({
    mutationKey: ["me", "atlas", userId],
    mutationFn: ({ body, mine, id }: { body: PutAtlas; mine: number; id: string }) => {
      // Query may start the mutation asynchronously. Check the owner again at the actual send,
      // including a session transition that has reached the cache but not this effect yet.
      if (!isCurrentOwner(mine, id)) {
        throw new Error("Atlas session changed before save");
      }
      return me.putAtlas(body);
    },
    retry: false,
    gcTime: 0,
    networkMode: "always",
  });
  // Alert targets follow the account's pins, so every write or adoption of them makes the alerts answer old.
  const pinsChanged = useCallback(() => void queryClient.invalidateQueries({ queryKey: ALERTS_KEY }), [queryClient]);

  // Everything below is read at send time, so refs: the queue always sends the latest of each.
  const revision = useRef<number | null>(null);
  const keys = useRef<ObserverKeys>({});
  const loading = useRef(false);
  const pending = useRef<Change[]>([]);
  const baseline = useRef<SavedAtlas | null>(null);
  // One per sign-in state. Callbacks keep the one they were made under, so a late one from an
  // earlier account finds it dead instead of writing into the current account.
  // eslint-disable-next-line react-hooks/exhaustive-deps -- a fresh object per sign-in is the point
  const token = useMemo(() => ({}), [userId, accountGeneration]);
  const liveToken = useRef<object | null>(null);
  const queued = useRef(false);
  const running = useRef(false);
  const baseRef = useRef(base);
  const tRef = useRef(t);
  const loadRef = useRef<(id: string) => void>(() => {});
  useEffect(() => {
    baseRef.current = base;
    tRef.current = t;
    telemetry.current = atlasTelemetry;
    sevenDay.current = atlas7d;
    pollerView.current = atlasPoller;
    sensorTiles.current = sensors;
    infoLoading.current = infoPending;
  });

  const markWhenSent = useRef<string | null>(null);
  const adopt = useCallback((doc: ServerAtlas) => {
    const { atlas, keys: next } = fromServer(doc, baseRef.current.latest(), keys.current, !telemetry.current, !sevenDay.current, !pollerView.current, !sensorTiles.current);
    keys.current = next;
    setObserverKeys(next);
    revision.current = doc.revision;
    baseRef.current.update(() => atlas);
    if (owner.current) setOwner(owner.current);
  }, []);

  const flush = useCallback(async (): Promise<void> => {
    if (running.current || loading.current || infoLoading.current || !isCurrentOwner(generation.current, owner.current)) return;
    // No revision means the first load failed: redo it in full (it adopts, or drops a foreign cache)
    // before anything is written.
    if (revision.current === null && owner.current) {
      loadRef.current(owner.current);
      return;
    }
    running.current = true;
    const mine = generation.current;
    try {
      while (queued.current && isCurrentOwner(mine, owner.current)) {
        queued.current = false;
        try {
          const rev = revision.current;
          // A conflict without a document cleared it: go back through the load before writing.
          if (rev === null) { queued.current = true; return; }
          const id = owner.current;
          if (!id) return;
          const body = toPut(baseRef.current.latest(), keys.current, rev, telemetry.current, sevenDay.current, pollerView.current, sensorTiles.current);
          const doc = await saveAtlas({ body, mine, id });
          if (!isCurrentOwner(mine, id)) return;
          // A save commits exactly rev + 1. Whatever the answer says, the next save builds on that, so a
          // newer copy from another device meets a conflict instead of being overwritten.
          if (queued.current) revision.current = rev + 1;
          else adopt(doc);
          pinsChanged();
          if (markWhenSent.current) {
            markSynced(markWhenSent.current);
            markWhenSent.current = null;
          }
        } catch (error) {
          const id = owner.current;
          if (!isCurrentOwner(mine, id)) return;
          queued.current = false;
          const current = isConflict(error) ? (asDocument(error) ?? (id ? await readAtlas(id).catch(() => null) : null)) : null;
          if (!isCurrentOwner(mine, id)) return;
          if (current) {
            adopt(current);
            pinsChanged();
            setNotice(tRef.current("atlas.conflict"));
          } else {
            revision.current = isConflict(error) ? null : revision.current;
            const cap = refusedCap(error);
            const over = cap === null ? 0 : baseRef.current.latest().pins.length - cap;
            setNotice(over > 0 ? tRef.current("atlas.overLimit", { count: cap!, remove: over }) : tRef.current("atlas.syncFailed"));
          }
        }
      }
    } finally {
      running.current = false;
      // A change made under a newer sign-in while this one was finishing still needs sending.
      if (queued.current && !loading.current && isCurrentOwner(generation.current, owner.current)) void flush();
    }
  }, [adopt, pinsChanged, readAtlas, saveAtlas, isCurrentOwner]);

  // The full ownership-aware load and adoption. Also the only way to get a revision: a flush
  // without one comes back here, so a failed first load never ends in a blind write.
  const load = useCallback((id: string) => {
    const mine = generation.current;
    if (!isCurrentOwner(mine, id)) return;
    loading.current = true;
    void (async () => {
      try {
        const doc = await readAtlas(id);
        // What an older server does not store is kept from the local copy, so the flags must be in first.
        await infoKnown();
        if (!isCurrentOwner(mine, id)) return;
        const local = baseline.current ?? baseRef.current.latest();
        let marked = true;
        try { marked = localStorage.getItem(syncedMarker(id)) !== null; } catch { /* storage blocked */ }
        let previous: string | null = null;
        try { previous = localStorage.getItem(OWNER_KEY); } catch { /* storage blocked */ }
        // A copy last synced to someone else is theirs: never merge it into this account, nor lend it anything.
        const foreign = previous !== null && previous !== id;
        const server = fromServer(doc, foreign ? null : local, {}, !telemetry.current, !sevenDay.current, !pollerView.current, !sensorTiles.current);
        keys.current = server.keys;
        setObserverKeys(server.keys);
        revision.current = doc.revision;
        let next = server.atlas;
        let upload = false;
        if (!marked && !foreign) {
          const merged = mergeAtlas(server.atlas, local, server.keys, doc.limit > 0 ? doc.limit : ATLAS_LIMIT_FALLBACK);
          if (merged.dropped > 0) setNotice(tRef.current("atlas.mergeDropped", { count: merged.dropped }));
          next = merged.atlas;
          upload = merged.upload;
        }
        // Changes made before the load answered go on top of what it loaded, as one write.
        for (const change of pending.current) next = change(next);
        if (pending.current.length > 0) upload = true;
        pending.current = [];
        baseRef.current.update(() => next);
        setOwner(id);
        // The marker waits for the upload, so a failed first upload is merged again next time.
        if (upload) {
          queued.current = true;
          markWhenSent.current = id;
        } else if (!marked || foreign) markSynced(id);
        setSyncedFor(id);
      } catch {
        if (isCurrentOwner(mine, id)) {
          // The held changes wait for the next change to retry; no loop against a failing server.
          queued.current = false;
          setNotice(tRef.current("atlas.loadFailed"));
        }
      } finally {
        if (isCurrentOwner(mine, id)) {
          loading.current = false;
          if (queued.current) void flush();
        }
      }
    })();
  }, [flush, infoKnown, readAtlas, isCurrentOwner]);

  useEffect(() => {
    // The queue is stable; drain this effect's waiters even if feature negotiation never finishes.
    const waiters = infoWaiters.current;
    loadRef.current = load;
    liveToken.current = token;
    generation.current += 1;
    revision.current = null;
    keys.current = {};
    queued.current = false;
    markWhenSent.current = null;
    pending.current = [];
    owner.current = userId;
    ownerGeneration.current = accountGeneration;
    baseline.current = null;
    if (userId) {
      baseline.current = baseRef.current.latest();
      load(userId);
    }
    // Leaving a sign-in ends its synced state, so the same account signing back in is not "synced" before its load.
    return () => {
      liveToken.current = null;
      generation.current += 1;
      loading.current = false;
      if (userId) void queryClient.cancelQueries({ queryKey: atlasQuery(userId).queryKey, exact: true });
      for (const resume of waiters.splice(0)) resume();
      setSyncedFor(null);
      setObserverKeys({});
    };
  }, [userId, load, token, queryClient, accountGeneration]);

  // A load and the writes held for /info go on once it has answered.
  useEffect(() => {
    if (infoPending) return;
    for (const resume of infoWaiters.current.splice(0)) resume();
    if (queued.current) void flush();
  }, [infoPending, flush]);

  const update = (change: Change) => {
    if (liveToken.current !== token || !isCurrentOwner(generation.current, userId)) return;
    base.update(change);
    if (!userId) return;
    setNotice(null);
    // Until a load has succeeded the change waits for it, so it lands on the account's own document.
    if (loading.current || revision.current === null) pending.current.push(change);
    queued.current = true;
    void flush();
  };
  // A card re-found under a new id, or an observer that turned out to be a node: the account already says so.
  const adjust = (change: Change) => { if (liveToken.current === token && isCurrentOwner(generation.current, userId)) base.update(change, !userId); };

  return { saved: base.saved, update, adjust, storageFailed: base.storageFailed, observerKeys, synced: userId !== null && syncedFor === userId, notice, clearNotice: () => setNotice(null) };
}
