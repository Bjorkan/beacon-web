# TanStack Query ownership

Beacon Web uses the Query v5 cache as the owner of REST server state. Keep transport functions in
`src/api/client.ts` and `src/api/auth.ts`; they do not maintain a second data cache. Use
`queryOptions` for shared resource definitions and `useInfiniteQuery` for cursor history. The
existing statistics query factories are an example of sharing options between a hook and prefetch.

## Query identity and transport

The official `@tanstack/eslint-plugin-query` recommended flat config runs as part of `npm run lint`.
Keep its rules enabled. The exhaustive-deps rule cannot infer equivalence between a canonical
`regionKey` and the resolved IATA list (or stats location) it represents. Narrow inline exceptions
preserve those shared cache identities, and Atlas uses its verified public key rather than mutable
pin metadata. Do not add a blanket exception for query dependencies.

- Use the same key and query function for the same resource. `src/api/queries.ts` shares server info,
  IATAs, observer records, node records and neighbors. A consumer may override freshness, polling
  and retry behavior. The same observer record is shared by Atlas, comparison and the dashboard.
  Observer activity and telemetry keys use the actual API window and bucket width; matching Atlas
  and dashboard series share the entry. Radio-to-node lookup is keyed by the normalized public key.
- Distinct representations must retain distinct keys: filtered list pages, time ranges, bucket
  widths, and Atlas node recovery by public key (the stored UUID may be obsolete).
- Forward the Query-provided AbortSignal through expensive, rapidly changing or private reads.
  Instance-wide bootstrap info and IATA reads deliberately finish when a view leaves: their small
  results are useful to the next view and are already shared. Do not pass Query's context object
  directly as a transport signal.
- Use Query's invalidation, reset and immutable cache updates instead of a separate REST cache.
  The central region watcher patches loaded node tables and the shared map/graph cache, queues
  adverts that race an in-flight page, and invalidates matching node details even when another
  view is mounted. Live updates mark inactive node-list variants stale;
  region departure also invalidates old region-scoped live lists. Do not launch all cached page
  refetches on every WebSocket event.
- Do not use global `refetchOnWindowFocus` as a replacement for live updates. Account session
  and version checks intentionally override the global setting. Visibility resume refreshes non-live
  resources, while reconnect/lag recovery refreshes live list families and never replays packet history.
  Packet head recovery resumes after a shared cooldown; entering a cached region resets its old chain.

## Deliberate exceptions

| Implementation | Reason it remains |
| --- | --- |
| WsManager | Query does not implement this WebSocket protocol, subscription acknowledgements, ping/pong, jitter, reconnect, visibility suspension or connection-wide path resolution. |
| LivePacketStore | A high-frequency, view-local ingress buffer preserves frozen scroll order, bounded live history, unique packet counts and observer membership. It publishes immutable snapshots in RAF batches rather than writing Query for every observation. REST history remains in Query. |
| Packet gap recovery | A separate one-shot Query fetches only the current head. Invalidating an infinite query re-fetches every retained page. Domain reconciliation requires overlap with retained REST history (not just post-gap live packets). Recovered head entries remain in Query without changing the existing cursor; the view latches the recovered prefix while scrolled away. A second lag notice queues a trailing head fetch. Abort and generation checks prevent obsolete recovery from changing a new view. |
| useInfinitePages | Query owns cursors, page data, fetch state and cancellation. Auto-chaining, a shared request budget, partial-result deduplication and one-second display batching are application behavior. An explicit 429 continuation timer preserves the established pause-and-resume behavior even after the bounded global retry policy is exhausted. |
| Cursor adapters | Older servers accept timestamp cursors, may reject opaque cursors, or omit paging metadata. Removing compatibility fallbacks changes which records can be reached. Query stops at a repeated continuation to avoid a request loop; distinct opaque cursors may share the same timestamp. |
| Unbounded retained pages | A page cap can evict the newest page while browsing older records. Virtualization limits DOM, not retained server data. Retention needs an explicit bidirectional cursor and scroll contract before changing. |
| Nodes and map live patches | WebSocket events may update already loaded rows, but do not establish filtered membership or authoritative pagination order. The shared map/graph cache and loaded rows in filtered node lists are patched centrally, with a bounded replay buffer for concurrent page requests; filtered Nodes membership still requires its view-specific poller logic. Inactive lists are invalidated instead of guessing membership. On lag, active live lists are refetched (including retained pages) and inactive lists marked stale; a server replay cursor would make that cheaper. |
| Observer directory | The server supplies a fixed coverage window and effective sort. A sort change invalidates the cursor chain. Polling stops after page one to avoid replaying the directory; status events update loaded rows. Its retry-delay override retains the existing directory-specific Retry-After behavior. |
| Channel pending-message buffer | A history response can overwrite a concurrent live cache update. Queue arrivals during the fetch and merge them afterward; an overflow invalidates the query. Query owns the messages, authoritative REST totals and separate live count watermarks. Structural sharing retains live watermarks only for overlapping messages, so a REST-only total can still be corrected. Receipt ordering and the merge policy remain domain logic. |
| Packet detail refresh throttle | A single event must not trigger a multi-megabyte detail request. The trailing five-second window joins an in-flight fetch, then invalidates for later observations. |
| Atlas synchronization | Query owns the private GET and PUT transport. The local document, coalescing queue, first-login merge, server feature negotiation and revision conflict policy remain domain logic. Mutation scopes serialize every mutation; they do not coalesce edits or choose a new base revision at send time. Reads and writes are not retried automatically: uncertain writes and conflicts require reconciliation. Mutation and query lifetimes are short; session/generation guards remain necessary. |
| Session cache cleanup | Identity changes clear private queries and mutation entries. A session generation is captured before dispatch and checked before transport and completion because clearing the mutation cache neither prevents an already scheduled send nor undoes a request already sent. Account writes are never automatically replayed on reconnect. Session-generation notifications follow the session query's successful update, so private views cannot re-render during cache cleanup. |
| useSecretSubmit and verification tokens | Passwords and one-time tokens must not be stored in Query's mutation variables or mutation function cache. Keep secret submission outside the cache; prevent double sends before a disabled button renders and discard stale-session completions. A one-time app code is handed directly to the validated redirect only while its view is active. |
| Region localStorage seed | This is a startup seed for a near-static, instance-scoped catalog. Query receives it as stale initialData and still fetches the authoritative list. Local user selections and Atlas draft data are not a second REST cache. The runtime theme catalog is a long-lived Query; applying CSS, palette revisions and persisted selection remain local UI effects. |
| 404 feature probes | Missing optional endpoints on older servers are represented by explicit null/unsupported values. Stop appropriate polling without conflating unsupported with temporary failure. |
| Rate limit status and page pacing | A shared API budget is transport-level state, not per-query retry state. Only a successful request dispatched after the latest 429 may clear that cooldown early; already in-flight successes cannot. Keep the 429/503 policy until the backend defines a stronger rate-limit scope. Reserved page slots are tied to the query hash and page count. |
| Derived list caches | The incremental flattener and sorter reduce work for very large datasets. Query structural sharing preserves page references but does not sort, deduplicate domain IDs or guarantee a bounded display publication rate. |

## Constraints for future changes

Preserve API URLs and parameters, feature gates, URL/deep-link behavior, account isolation,
ordering, scroll anchoring, and the behavior of supported older servers. Use stable IDs and
immutable cache updates; never mutate Query's existing data. Do not automatically retry unsafe
writes. Keep the existing test suite and add real QueryClient lifecycle tests when changing
cache or cancellation behavior.

A backend replay cursor, authoritative filter membership and stable pagination snapshots would
allow further simplification without guessing at missing events. These are separate backend
changes; do not silently change the frontend search contract or evict history to hide complexity.

References: [query options](https://tanstack.com/query/latest/docs/framework/react/guides/query-options),
[cancellation](https://tanstack.com/query/latest/docs/framework/react/guides/query-cancellation),
[infinite queries](https://tanstack.com/query/latest/docs/framework/react/guides/infinite-queries),
[mutations](https://tanstack.com/query/latest/docs/framework/react/guides/mutations),
[render optimizations](https://tanstack.com/query/latest/docs/framework/react/guides/render-optimizations),
and [useQueries](https://tanstack.com/query/latest/docs/framework/react/reference/useQueries).
