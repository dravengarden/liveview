---
type: living_spec
status: current
description: Content identity, manifest ingestion and offline resolution for browser and native readers.
---

# Content replica

### req-rp0001: One content owner

The TypeScript IndexedDB replica MUST own reader content in both native and browser environments. The native scheme must not serve chapter resolution or maintain a separate content database.

- Verified-by: `test:web/src/replica/replica.test.ts::contentFetch in the native shell never hits lvsync://resolve`
- Verified-by: `test:web/src/replica/replica.test.ts::native-sync facade never uses deleted scheme content routes`

### req-rp0002: Manifest compatibility

The manifest protocol is version 1. The client MUST reject a newer protocol before applying it; the manifest carries a root and resource rows with path, hash, kind, bytes and URL. Incompatible protocol changes require a version bump. The server manifest root incorporates the media epoch after audio baking changes it, so a new audio identity can refresh independently of a corpus deploy.

- Verified-by: `test:web/src/replica/replica.test.ts::protocol_version newer than 1 is rejected`
- Verified-by: `test:src/store/pg.rs::baking_audio_moves_the_manifest_root`

### req-rp0003: Conditional manifest refresh

Refresh MUST be single-flight, probe /api/root, and fetch /api/dag when the applied root differs (or first boot needs a DAG). An unchanged root or 304 preserves the current replica; a failed refresh does not discard it.

- Verified-by: `test:web/src/replica/replica.test.ts::refreshReplicaManifest fetches /api/dag only when /api/root changes`
- Verified-by: `test:web/src/replica/replica.test.ts::refreshReplicaManifest is single-flight and conditional on the applied root`

### req-rp0004: Atomic adoption

A DAG application MUST update paths, blob metadata, totals, root and dropped-native-audio work in one transaction before adopting the in-memory path index. Preserve existing bodies and present/pinned flags for retained hashes; do not rewrite unchanged path or blob rows.

- Verified-by: `test:web/src/replica/replica.test.ts::applyDag present is max(old, incoming) and never clobbers 1`
- Verified-by: `test:web/src/replica/replica.test.ts::applyDag only rewrites blob rows whose metadata changed`
- Verified-by: `test:web/src/replica/replica.test.ts::applyDag rewrites only changed paths and drops removed ones`

### req-rp0005: Artwork participates in identity

Covers, backdrops and card backdrops MUST be content-addressed, represented in the deployed catalog identity and enumerated as DAG resources when available. Artwork object URLs follow the current manifest hash, not a persistent URL-keyed artwork side cache.

- Verified-by: `test:src/sync/run.rs::catalog_artwork_changes_deploy_root_without_content_operations`
- Verified-by: `test:src/http/policy_tests.rs::artwork_resource_is_content_addressed_and_book_scoped`
- Verified-by: `test:web/src/replica/replica.test.ts::artwork blob URL is dropped when applyDag changes the hash`

### req-rp0006: Hash-addressed reads

A stored manifest body MUST be served without a network request. A miss resolves the resource URL against the server, returns a successful body even if persistence fails, and retains real remote 4xx responses. Offline misses return 504.

- Verified-by: `test:web/src/replica/replica.test.ts::replica resolve serves a cache hit without network`
- Verified-by: `test:web/src/replica/replica.test.ts::replica resolve miss fetches the absolute URL and puts`
- Verified-by: `test:web/src/replica/replica.test.ts::persist failure after a 200 still returns the body`
- Verified-by: `test:web/src/replica/replica.test.ts::replica resolve preserves a real remote 404`
- Verified-by: `test:web/src/replica/replica.test.ts::replica resolve returns 504 offline and does not hang`

### req-rp0007: Mutable metadata is separate

Resources outside the manifest and rootless list resources MUST use URL-keyed metadata reads, not immutable hash hits. Explicit cache-first reads may return the existing copy immediately; otherwise use the freshness behavior in the connectivity contract.

- Verified-by: `test:web/src/replica/replica.test.ts::a rootless list resource is read url-keyed, so it keeps refreshing`
- Verified-by: `test:web/src/replica/replica.test.ts::url-keyed cacheFirst serves the stored copy without a second fetch`

### req-rp0008: Artwork materialization

Local stored art MUST be usable as an object URL. Concurrent materialization of the same identity shares the result and must not revoke a URL still being produced for that identity.

- Verified-by: `test:web/src/replica/replica.test.ts::cover blob URL helper materializes from a local IDB body`
- Verified-by: `test:web/src/replica/replica.test.ts::concurrent artwork materialization shares one URL and never revokes it`

### req-rp0009: Schema compatibility

Upgrade the replica in place without dropping bodies; older bundles MUST be able to open an already-upgraded compatible database. A replica failure degrades reads to the network.

- Verified-by: `test:web/src/replica/replica.test.ts::a v1 replica upgrades in place and keeps its bodies`
- Verified-by: `test:web/src/replica/replica.test.ts::an older bundle opens a database a newer bundle already upgraded`
- Verified-by: `test:web/src/replica/replica.test.ts::reads degrade to the network when the replica is disabled or IDB breaks`

### req-rp0010: Media identity and placement

Audio metadata MUST retain the DAG identity and byte count without placing audio bodies in IndexedDB. The playback and retention contracts govern native files and browser audio Cache Storage.

- Verified-by: `test:web/src/replica/replica.test.ts::audio metadata put does not increment cachedCount until present flips`
- Verified-by: `test:web/src/pwa.test.ts::audio is served from the shared payload store with offline seeking`

### req-rp0011: Background fill

Eager text/art fill MUST deduplicate in-flight work, back off failed hashes and respect body persistence policy. Prefer worker execution with a time-budgeted main-thread fallback.

- Verified-by: `test:web/src/replica/replica.test.ts::eager text fill is single-flight and backs off failing hashes`
- Verified-by: `test:web/src/replica/replica.test.ts::missingTextArt omits kinds that must not persist bodies`
- Verified-by: `test:web/src/replica/worker.test.ts::main-thread fallback honors a 16 ms time budget`

### req-rp0012: Speech variants remain distinct

Ready speech variant audio and marks MUST be enumerated with profile-specific synthetic paths and blob URLs, distinct from default chapter audio. A variant must not overwrite the default identity in older or current readers.

- Verified-by: `test:web/src/audio/speech.test.ts::variant DAG entries cannot overwrite default chapter audio`

## Known Implementation Deviations

- S01 — Non-audio response bodies are currently persisted under manifest-supplied identities without visible body digest verification: see [worker fill](../../web/src/replica/worker.ts), [read-through resolution](../../web/src/replica/resolve.ts), and [blob persistence](../../web/src/replica/blobs.ts). A manifest identity is not evidence that the fetched bytes match it. This is an integrity gap to investigate separately, not a required behavior. List identities can be synthetic root/URL identifiers, and rendered text and read-along identities are derived from source/render metadata. Any verification design must distinguish these from actual body digests, rather than assuming every resource hash is a digest of the HTTP response.

## Related contracts

- [Cache retention](../domains/cache-retention.md)
- [Connectivity](../domains/connectivity.md)
- [Thin native host decision](../decisions/adr-0005-thin-native-host-idb-replica.md)
