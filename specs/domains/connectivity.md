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

URL-keyed reads with local data MUST not wait indefinitely: return a fresh successful answer within a short grace window (1.2 seconds), otherwise local data with x-lv-stale; known-unreachable server has no grace wait. Background successful fetch may refresh the stored copy. Without local data, the usual fetch budget is 15 seconds, shortened to 4 seconds for a known-unreachable server to allow recovery probes. The budget covers the body as well: it starts anew with each part that arrives, so that a slow transfer may finish and one that stands still ends.

- Verified-by: `test:web/src/replica/replica.test.ts::a slow server never holds a url-keyed read that has a local copy`
- Verified-by: `test:web/src/replica/replica.test.ts::a known-unreachable server serves the local copy without waiting`
- Verified-by: `test:web/src/replica/replica.test.ts::a fast server answer wins over the local copy`
- Verified-by: `test:web/src/replica/local-read.test.ts::a chapter that is not here is given up when its body stalls`

### req-cn0004: Cached shelf first

Render the shelf from cached metadata first and revalidate in background. Acknowledged library edits replace cached metadata for immediate offline reads.

- Verified-by: `test:web/src/replica/replica.test.ts::acknowledged library edits replace cached metadata for immediate offline reads`

### req-cn0005: Queued user state

Settings, scroll progress and the audio switch of a book MUST be optimistic, with only the final pending value per namespaced key persisted along with the edit timestamp. The queue is kept in localStorage and in the replica database, so losing either copy loses no entry; on start the newer copy of a key wins. Both copies follow one rule, applied to the stored entry at the moment of writing: an entry is replaced only by a newer one, and removed only by the delivery of itself or of a newer one. Entries are ordered by timestamp, then by value; a new edit is always later than the one it follows in its tab. A tab therefore leaves the entries of other tabs alone. The localStorage form is the one earlier reader bundles read.

- Verified-by: `test:web/src/queue-survives.test.ts::the queue survives the loss of localStorage, and of the database`
- Verified-by: `test:web/src/queue-survives.test.ts::the newer of two stored copies wins`
- Verified-by: `test:web/src/queue-survives.test.ts::an older edit never replaces a newer one in the database`
- Verified-by: `test:web/src/queue-survives.test.ts::of two edits in one millisecond the later one stays`
- Verified-by: `test:web/src/queue-survives.test.ts::one tab leaves the edits of another in localStorage`

### req-cn0006: Delivery and conflict resolution

The server arbitrates last-write-wins using the original edit timestamp and answers 204 whether the value was stored or lost to a newer one. Only that answer, not reached through a redirect, retires an entry, and only the matching sent value, never a newer edit queued during delivery. An edit that was replaced before its turn is not sent. A refusal, an error, a sign-in answer or a portal's page MUST keep the entry.

- Verified-by: `test:web/src/queue-survives.test.ts::queued progress survives every refusal and a restart, and is delivered later`
- Verified-by: `test:web/src/queue-survives.test.ts::an edit made during a pass is sent instead of the one it replaces`
- Verified-by: `test:web/src/session-clients.test.ts::a queued write outlives the session and is delivered with the next`
- Verified-by: `test:web/src/queue-survives.test.ts::an acknowledgement removes no other edit, not even one of the same millisecond`
- Verified-by: `test:src/store/sqlite.rs::the_newest_progress_and_setting_win`
- Verified-by: `test:src/store/jobs.rs::a_book_that_is_off_gets_no_work_and_keeps_its_audio`

### req-cn0007: Retry on recovery

Restore the outbound queue after the API shim is installed. Nothing is sent until the database has told what it has, for ten seconds at most; a replica that comes into use after the start still restores its entries. Drain after that, online, foreground, server reachability recovery, socket open, sign-in and a 20-second retry interval. A browser offline hint, a missing session and a resting server defer write flushes. A key that was refused waits by itself (req-cn0011), also after a newer edit, and holds up no other key. Concurrent flushes must not race; a dirty queue is re-drained by its current owner.

- Verified-by: `test:web/src/queue-survives.test.ts::nothing is sent before the database told what it has`
- Verified-by: `test:web/src/queue-survives.test.ts::a database that never tells holds the queue back for a while only`
- Verified-by: `test:web/src/queue-survives.test.ts::a replica that comes into use late gives the queue what it has`
- Verified-by: `test:web/src/queue-survives.test.ts::a refused key waits its turn, also after a newer edit; other keys go out`
- Verified-by: `test:web/src/queue-survives.test.ts::a resting server is not asked for queued writes`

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

### req-cn0011: One address is not asked again and again

A background download or a queued write that fails MUST wait one minute before its address is asked again, twice as long after each further failure, and at most six hours. A refusal (4xx) allows three tries a day. The waits survive a restart. Success ends them, and so does the reader who asks to try again. They never delay what a reader opens.

- Verified-by: `test:web/src/retry-limits.test.ts::an unanswered address waits a minute, then twice as long, up to six hours`
- Verified-by: `test:web/src/retry-limits.test.ts::a refused address is asked at most three times a day`
- Verified-by: `test:web/src/retry-limits.test.ts::the waits survive a restart and end with success or the reader's wish`
- Verified-by: `test:web/src/replica/fill.test.ts::a refused body is not asked for again until its wait is over`

### req-cn0012: A failing server is left alone

After five API failures in a row (no answer, 5xx or 429) the reader MUST stop asking and send one probe at a time, 30 seconds after the failure at first and at most 15 minutes apart. `Retry-After` is honoured from the first answer that carries it, up to a day. Any other answer ends the rest, a refusal for want of a session included. A write, a chapter that the reader opens and the device does not have, a returning network, an open socket or the reader's wish makes the next probe due at once, except against `Retry-After`. A probe that is cancelled leaves its turn to the next request. Reads of stored content are unaffected.

- Verified-by: `test:web/src/server-gate.test.ts::five failures in a row leave the server alone, four or a success between do not`
- Verified-by: `test:web/src/server-gate.test.ts::one probe at a time, from half a minute to a quarter of an hour apart`
- Verified-by: `test:web/src/server-gate.test.ts::a waiting reader may probe at once, but not against Retry-After`
- Verified-by: `test:web/src/server-gate.test.ts::a cancelled probe leaves its turn to the next request`
- Verified-by: `test:web/src/server-gate.test.ts::a request from before the rest that is cancelled does not end the probe's turn`
- Verified-by: `test:web/src/replica/local-read.test.ts::a chapter that no manifest lists yet may find out that the server is back`
- Verified-by: `test:web/src/server-gate.test.ts::fetch learns from answers and holds requests back while the server rests`
- Verified-by: `test:web/src/replica/fill.test.ts::a server that fails every request is left alone after a few`

The [replica](../architecture/content-replica.md) owns content resolution. The outbound settings/progress queue is separate from the replica's fetch/evict worklist.
