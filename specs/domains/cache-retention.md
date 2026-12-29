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

Audio pinning MUST operate only on audio hashes. Pins exempt present rows from making room and from the audio cap.

- Verified-by: `test:web/src/replica/replica.test.ts::pinAudio skips non-audio hashes`
- Verified-by: `test:web/src/replica/storage-rules.test.ts::audio over the limit goes least recently played first, protected files never`

### req-cr0005: A full device

When storage is full, the app MUST give up audio only, least recently played first and never pinned or unlisted audio. Text and images are never deleted for room. When there is no audio to give up, downloads stop, are tried again after ten minutes or when the reader asks, and the reader is told. A body that could not be stored is never reported as stored.

- Verified-by: `test:web/src/replica/storage-rules.test.ts::a full device gives up audio, never text or images`
- Verified-by: `test:web/src/replica/storage-rules.test.ts::with nothing left to give up, downloads stop, the reader is told, and the library stands`
- Verified-by: `test:web/src/replica/storage-rules.test.ts::a small body that still fits does not end the wait for room`
- Verified-by: `test:web/src/replica/replica.test.ts::putBlob throws when eviction rounds run out before the write fits`
- Verified-by: `test:web/src/replica/replica.test.ts::QuotaExceededError is recognized when WebKit leaves txn.error null`

### req-cr0006: Artwork degradation

When a full device has no audio to give up, full-size artwork persistence may be disabled for cover, backdrop and asset kinds. Card-backdrop bodies remain eligible, and stored bodies stay. It is enabled again when the reader asks to try again, when a body is stored after the wait, and at the latest when the wait is over. Worker and main-thread policy changes MUST agree.

- Verified-by: `test:web/src/replica/replica.test.ts::missingTextArt omits kinds that must not persist bodies`
- Verified-by: `test:web/src/replica/storage-rules.test.ts::images are downloaded again on the reader's wish, on a later success and after the wait`

### req-cr0007: Audio cap eviction

Enforce the cap on present audio bytes by unpinned per-file LRU; mark evicted rows absent but retain their metadata for later downloads. A cap cannot force out pinned or unlisted entries. Browser deletion must remove both current and legacy payloads.

- Verified-by: `test:web/src/replica/replica.test.ts::audio cap eviction skips placeholders, enforces the cap, and keeps the row`
- Verified-by: `test:web/src/pwa.test.ts::audio eviction removes both current and legacy playback payloads`

### req-cr0008: Bounded storage access

Avoid getAll on the blob store. Refresh recency on reads through a debounced touch rather than synchronous per-read mutation; learn stored bodies using index keys.

- Verified-by: `test:web/src/replica/replica.test.ts::replica modules never getAll() blobs`
- Verified-by: `test:web/src/replica/replica.test.ts::store hits refresh LRU recency through a debounced touch`
- Verified-by: `test:web/src/replica/replica.test.ts::seedKnownBodies learns stored bodies from index keys, not audio or placeholders`

### req-cr0009: Durable worklists

Serialize fetch/evict worklist changes and deduplicate hashes. Persist native audio evictions in the transaction that drops the row, replay on startup unless the hash is listed again, and do not accumulate native eviction work on a PWA.

- Verified-by: `test:web/src/replica/replica.test.ts::worklist mutations serialize overlapping enqueueFetch`
- Verified-by: `test:web/src/replica/replica.test.ts::applyDag records dropped audio on worklist.evict in the same apply`
- Verified-by: `test:web/src/replica/replica.test.ts::worklist persists and replay evicts queued hashes`
- Verified-by: `test:web/src/replica/replica.test.ts::without a native audio store, evictions are never queued (PWA)`

### req-cr0010: Bound download admission

Bulk missing-audio admission MUST fit remaining cap. Startup must not bulk replay audio before book policy and listening priority are known.

- Verified-by: `test:web/src/replica/replica.test.ts::enqueueMissingAudio bounds the worklist to remaining cap in one mutation`
- Verified-by: `test:web/src/replica/replica.test.ts::startup does not bulk replay audio before the book policy and priority are known`

### req-cr0011: What may go

Nothing downloaded is removed except by the reader, by the audio cap, to make room (req-cr0005), or by an update once its replacement is stored. Text, images and lists of a book that left the library go with the next manifest; its audio stays (req-cr0013). Browser persistent-storage requests are best-effort, so the system may still delete the store. Neither a manifest nor a pin is a guarantee that bytes are physically available.

- Verified-by: `test:web/src/replica/interrupted-update.test.ts::a book that left the library goes with the next sync`

### req-cr0012: Browser audio verification

The browser worker MUST verify the BLAKE3 identity of newly cached audio bytes before publishing them. It bounds complete-body buffering (64 MiB maximum) and transfer concurrency; timeouts measure inactivity, not total download duration.

- Verified-by: `test:web/src/pwa.test.ts::audio payload integrity uses the server's BLAKE3 identity`
- Verified-by: `test:web/src/pwa.test.ts::slow audio can exceed two minutes while a stalled transfer still times out`

### req-cr0013: Audio the library no longer has

Audio that a manifest no longer names MUST stay on the device with its marks, exempt from every limit, because nothing could bring it back. What is unlisted is read from the stored records in the transaction that frees or removes audio, because another tab may have applied a newer manifest. New speech replaces an old file only once it is stored, and not while the old one plays. Only the reader deletes unlisted audio, after a confirmation, and that frees the audio store as well.

- Verified-by: `test:web/src/replica/audio-unlisted.test.ts::audio the server lists no more stays, with its marks, whatever the limits say`
- Verified-by: `test:web/src/replica/audio-unlisted.test.ts::only the reader removes it, and that frees the audio store too`
- Verified-by: `test:web/src/replica/audio-unlisted.test.ts::new speech replaces the old file only once it is stored`
- Verified-by: `test:web/src/replica/audio-unlisted.test.ts::a file listed again is an ordinary download again`
- Verified-by: `test:web/src/audio/kept-audio.test.ts::a recording that is playing is replaced after it`
- Verified-by: `test:web/src/audio/kept-audio.test.ts::a manifest that arrives while a recording plays does not replace it either`
- Verified-by: `test:web/src/replica/audio-unlisted.test.ts::audio that another tab found unlisted is not freed`
- Verified-by: `test:web/src/replica/audio-unlisted.test.ts::audio that another tab found listed again is not removed`

### req-cr0014: A library the system deleted

A mark outside the database records that a library was stored. When the database is found empty in spite of it, the app MUST say so once and download the library again by the ordinary fill. If the system deletes the mark as well, the start cannot be told from a first one, and only the download follows.

- Verified-by: `test:web/src/replica/evicted-store.test.ts::a deleted database is noticed once and filled again`

### req-cr0015: A whole book on mobile data

On mobile data, audio beyond the current chapter and the next two MUST wait for Wi-Fi, unless the reader asked for that book. The next two are counted among all chapters of the book, also those without audio. The contents then say so and offer the download; the answer is kept on this device for that book. Opening a chapter or pressing play always loads its audio, text and images are not held back, and the Wi-Fi-only setting still stops every audio download in advance. A browser that does not tell the kind of its network is taken for one without mobile data.

- Verified-by: `test:web/src/audio/preload.test.ts::on mobile data the rest of a book waits until the reader asks for it`
- Verified-by: `test:web/src/audio/contents.test.ts::the chapters are counted in the whole book, not only among those with audio`
- Verified-by: `test:web/src/audio/book-preload.test.ts::a book is downloaded whole on mobile data only once the reader asked for it`
- Verified-by: `test:web/src/reader/reader.test.tsx::a book's audio is counted by what this device holds`

See [updates that take nothing away](../decisions/adr-0013-updates-that-take-nothing-away.md), [retention decision](../decisions/adr-0007-retention-bounded-offline-availability.md) and [server GC decision](../decisions/adr-0008-current-reference-gc-without-snapshot-rollback.md). Server GC is distinct from local quota and cap eviction.
