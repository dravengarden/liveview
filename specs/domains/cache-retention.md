---
type: living_spec
status: current
description: Bounded offline availability, accounting, pinning and eviction across replica payload stores.
---

# Cache retention

### req-cr0001: Count identities, not paths

Totals MUST count each unique DAG hash once. Cached counts and bytes count present rows only, with aggregate rows updated transactionally alongside blob mutations. Read the aggregate rows for summary counts and bytes, without scanning payload rows. Startup reconciles historical per-path totals.

- Verified-by: `test:web/src/replica/replica.test.ts::DAG totals count each blob once even when several paths share it`
- Verified-by: `test:web/src/replica/replica.test.ts::agg cached* counts only present=1; totals come from the DAG`
- Verified-by: `test:web/src/replica/replica.test.ts::initReplica heals totals written under an older per-path counting rule`

### req-cr0002: Payload separation

Audio bodies MUST stay outside IDB. Native files and browser Cache Storage are payload stores, while the TypeScript replica owns retention policy and presence accounting. Metadata-only audio rows do not count as cached downloads.

- Verified-by: `test:web/src/replica/replica.test.ts::audio metadata put does not increment cachedCount until present flips`
- Verified-by: `test:web/src/pwa.test.ts::audio is served from the shared payload store with offline seeking`

### req-cr0003: Download defaults and policy

Use eager mode for native or download-enabled browser readers, lazy otherwise. Default to allowing cellular and a 20 GiB audio cap; preserve explicit user overrides. Opting out of browser downloads MUST preserve queued work until resumed.

- Verified-by: `test:web/src/replica/replica.test.ts::download defaults allow cellular and preserve stored strategy and network overrides`
- Verified-by: `test:web/src/replica/replica.test.ts::browser download opt-out preserves queued content until downloads resume`

### req-cr0004: Pin exemption

Audio pinning MUST operate only on audio hashes. Pins exempt present rows from quota and cap LRU eviction, not from removal when the current DAG no longer references a hash.

- Verified-by: `test:web/src/replica/replica.test.ts::pinAudio skips non-audio hashes`
- Verified-by: `test:web/src/replica/replica.test.ts::LRU eviction uses openCursor, batch cap, and skips pins`

### req-cr0005: Quota recovery

On IndexedDB quota failure, evict unpinned present non-audio rows using bounded LRU cursor batches (32 by default). Skip placeholders; if retries cannot fit, surface the failure rather than reporting a successful write.

- Verified-by: `test:web/src/replica/replica.test.ts::QuotaExceededError evicts unpinned image/text LRU in bounded batches`
- Verified-by: `test:web/src/replica/replica.test.ts::quota LRU eviction skips present=0 placeholder rows`
- Verified-by: `test:web/src/replica/replica.test.ts::putBlob throws when eviction rounds run out before the write fits`
- Verified-by: `test:web/src/replica/replica.test.ts::QuotaExceededError is recognized when WebKit leaves txn.error null`

### req-cr0006: Artwork degradation

When quota recovery cannot free space, full-size artwork persistence may be disabled for cover, backdrop and asset kinds. Card-backdrop bodies remain eligible. Worker and main-thread policy changes MUST agree.

- Verified-by: `test:web/src/replica/replica.test.ts::missingTextArt omits kinds that must not persist bodies`
- Verified-by: `test:web/src/replica/replica.test.ts::full-size artwork policy flips notify listeners once per change`

### req-cr0007: Audio cap eviction

Enforce the cap on present audio bytes by unpinned per-file LRU; mark evicted rows absent but retain their metadata for later downloads. A cap cannot force out pinned entries. Browser deletion must remove both current and legacy payloads.

- Verified-by: `test:web/src/replica/replica.test.ts::audio cap eviction skips placeholders, enforces the cap, and keeps the row`
- Verified-by: `test:web/src/pwa.test.ts::audio eviction removes both current and legacy playback payloads`

### req-cr0008: Bounded storage access

Avoid getAll on the blob store. Refresh recency on reads through a debounced touch rather than synchronous per-read mutation; learn stored bodies using index keys.

- Verified-by: `test:web/src/replica/replica.test.ts::replica modules never getAll() blobs`
- Verified-by: `test:web/src/replica/replica.test.ts::store hits refresh LRU recency through a debounced touch`
- Verified-by: `test:web/src/replica/replica.test.ts::seedKnownBodies learns stored bodies from index keys, not audio or placeholders`

### req-cr0009: Durable worklists

Serialize fetch/evict worklist changes and deduplicate hashes. Persist dropped native audio eviction in the DAG transaction, replay on startup, and do not accumulate native eviction work on a PWA.

- Verified-by: `test:web/src/replica/replica.test.ts::worklist mutations serialize overlapping enqueueFetch`
- Verified-by: `test:web/src/replica/replica.test.ts::applyDag records dropped audio on worklist.evict in the same apply`
- Verified-by: `test:web/src/replica/replica.test.ts::worklist persists and replay evicts queued hashes`
- Verified-by: `test:web/src/replica/replica.test.ts::without a native audio store, evictions are never queued (PWA)`

### req-cr0010: Bound download admission

Bulk missing-audio admission MUST fit remaining cap. Startup must not bulk replay audio before book policy and listening priority are known.

- Verified-by: `test:web/src/replica/replica.test.ts::enqueueMissingAudio bounds the worklist to remaining cap in one mutation`
- Verified-by: `test:web/src/replica/replica.test.ts::startup does not bulk replay audio before the book policy and priority are known`

### req-cr0011: Offline availability is conditional

Offline access is limited to retained bodies. Browser persistent-storage requests are best-effort; storage pressure, opt-out, cap and DAG replacement can limit availability. Neither a manifest nor a pin is a guarantee that bytes are physically available.

### req-cr0012: Browser audio verification

The browser worker MUST verify the BLAKE3 identity of newly cached audio bytes before publishing them. It bounds complete-body buffering (64 MiB maximum) and transfer concurrency; timeouts measure inactivity, not total download duration.

- Verified-by: `test:web/src/pwa.test.ts::audio payload integrity uses the server's BLAKE3 identity`
- Verified-by: `test:web/src/pwa.test.ts::slow audio can exceed two minutes while a stalled transfer still times out`

See [retention decision](../decisions/adr-0007-retention-bounded-offline-availability.md) and [server GC decision](../decisions/adr-0008-current-reference-gc-without-snapshot-rollback.md). Server GC is distinct from local quota and cap eviction.
