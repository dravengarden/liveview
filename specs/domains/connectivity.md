---
type: living_spec
status: current
description: Device and server reachability, stale reads, mutation delivery and reconnect recovery.
---

# Connectivity

### req-cn0001: Separate device and server signals

Track device network state separately from server reachability. Native network events and browser online/offline events inform UI; a live socket or non-gateway HTTP response establishes server reachability. Network failure and 502/503/504 indicate unreachable.

- Verified-by: `test:web/src/connectivity.test.ts::the shell's NWPathMonitor events drive every offline reader in one step`
- Verified-by: `test:web/src/replica/replica.test.ts::a failed request marks the server unreachable`

### req-cn0002: Native offline is authoritative

At reader boot wire the replica offline probe to native offline evidence; absent an explicit offline request, only that evidence may suppress replica network reads entirely; a false browser online hint MUST NOT prevent reachable content from loading.

- Verified-by: `test:web/src/replica/replica.test.ts::a false browser online hint does not suppress reachable reader content`
- Verified-by: `test:web/src/replica/replica.test.ts::replica fetch budget is 0 offline and longer than 1.5s online`

### req-cn0003: Stale metadata fallback

URL-keyed reads with local data MUST not wait indefinitely: return a fresh successful answer within a short grace window (1.2 seconds), otherwise local data with x-lv-stale; known-unreachable server has no grace wait. Background successful fetch may refresh the stored copy. Without local data, the usual fetch budget is 15 seconds, shortened to 4 seconds for a known-unreachable server to allow recovery probes.

- Verified-by: `test:web/src/replica/replica.test.ts::a slow server never holds a url-keyed read that has a local copy`
- Verified-by: `test:web/src/replica/replica.test.ts::a known-unreachable server serves the local copy without waiting`
- Verified-by: `test:web/src/replica/replica.test.ts::a fast server answer wins over the local copy`

### req-cn0004: Cached shelf first

Render the shelf from cached metadata first and revalidate in background. Acknowledged library edits replace cached metadata for immediate offline reads.

- Verified-by: `test:web/src/replica/replica.test.ts::acknowledged library edits replace cached metadata for immediate offline reads`

### req-cn0005: Queued user state

Settings and scroll progress MUST be optimistic, with only the final pending value per namespaced key persisted to localStorage along with the edit timestamp. Storage failure leaves an in-memory queue; it is not durable across reload.

### req-cn0006: Delivery and conflict resolution

The server arbitrates last-write-wins using the original edit timestamp. The outbound queue retains entries on thrown fetch or HTTP 5xx; other HTTP responses retire only the matching sent value, never a newer edit queued during delivery.

- Verified-by: `test:src/store/pg.rs::progress_and_settings_roundtrip`

### req-cn0007: Retry on recovery

Restore the outbound queue after the API shim is installed. Drain on startup, online, foreground, server reachability recovery, socket open and a 20-second retry interval. A browser offline hint defers write flushes. Concurrent flushes must not race; a dirty queue is re-drained by its current owner.

### req-cn0008: Socket catch-up

Reconnect MUST trigger catch-up listeners even on the first successful connection if startup served stale data. Root polling runs more frequently while disconnected; a connected socket is not the only recovery path.

- Verified-by: `test:web/src/liveSocket.test.ts::the first connect catches up when startup read the local copy`
- Verified-by: `test:web/src/liveSocket.test.ts::polls run every tick while disconnected and slowly while connected`
- Verified-by: `test:web/src/liveSocket.test.ts::only a reconnect, not the first connect, asks listeners to catch up`

### req-cn0009: Offline reads degrade safely

A manifest refresh failure retains the applied root; a local-body miss while offline returns 504 instead of hanging. If IDB is inaccessible, reads degrade to network rather than rejecting solely due to the replica.

- Verified-by: `test:web/src/replica/replica.test.ts::refreshReplicaManifest is single-flight and conditional on the applied root`
- Verified-by: `test:web/src/replica/replica.test.ts::replica resolve returns 504 offline and does not hang`
- Verified-by: `test:web/src/replica/replica.test.ts::reads degrade to the network when the replica is disabled or IDB breaks`

### req-cn0010: The start has an end

Before React renders, a person sees only the static splash. Every wait before the first render MUST have a limit: 2 seconds for the native host's origins, 8 seconds for the replica. After that the reader renders with the configured origins or without the replica, and uses a replica that becomes ready later. The start leaves performance marks `lv-boot:start`, `remote`, `replica` or `without-replica`, and `render`, so a start that hangs can be told apart from one that never ran.

- Verified-by: `test:web/src/boot.test.ts::a replica that never answers does not keep the reader on its splash`
- Verified-by: `test:web/src/boot.test.ts::a replica that is ready late is used from then on`
- Verified-by: `test:web/src/apiBase.test.ts::a native host that never answers does not hold the start`

The [replica](../architecture/content-replica.md) owns content resolution. The outbound settings/progress queue is separate from the replica's fetch/evict worklist.
