---
type: adr
status: accepted
description: Decision to keep serving stored versions until their replacements are stored, and to bound retries.
---

# ADR 0013: Updates that take nothing away

## Status

Accepted. Extends [ADR 0007](adr-0007-retention-bounded-offline-availability.md): retention is still bounded, but an update is no longer a reason to lose a body.

## Context

Applying a manifest used to delete the bodies it no longer named and to point every path at its new hash. Until the new bodies arrived, the old ones were gone. Lists were addressed by the deploy root, so every publication replaced the shelf and the contents of every book. An update followed by a lost connection could therefore leave a complete library that did not open. Queued progress was dropped on any answer below 500, a full device deleted its oldest texts, and audio that left the library was deleted from devices that could never fetch it again.

## Decision

- **Two versions of a path.** The path row keeps the served version where it always was (`hash`) and names the listed one in an optional `next`. The served version moves when its replacement is stored, chapter by chapter. The database version is unchanged.
- **A chapter is ready with its images.** The device reads which images a stored text names, because the manifest does not say it. An image that the server keeps failing to give stops counting after three refusals or ten failures; a missing picture is then better than an old text for good.
- **Content addresses for lists.** The server hashes what a list says.
- **Audio outlives the manifest.** Unlisted audio stays until the reader deletes it, and plays in place of a recording that is not here yet.
- **Only audio makes room.** A full device otherwise stops downloading and says so.
- **Only a 204 retires a queued write**, and the queue has two copies.
- **Two limits on asking**: one for each address and one for the whole server.
- **Short steps instead of one transaction.** IndexedDB starts no read in a store that a transaction writes. One transaction for a whole update made every chapter wait for it, on a phone with a large library for longer than a person does. The steps are ordered so that the library is whole after each, and an update that stopped is made again from what is stored.

Rejected: keeping the new version in `hash` and the old one in a `prev` field. An earlier reader bundle knows only `hash`, so after going back to it every chapter still outstanding would not open. Also rejected: a second set of stores for the new version, which needs a database version that earlier bundles were not written for, and twice the space.

## Consequences

During an update some chapters are of the older version, and the root counts as complete only once all bodies other than audio are stored. Stored audio can exceed the cap by what the library no longer has; the reader sees how much. The manifest costs the server a few small queries for each book when the root moves; it is built once for each root. A device that downloads nothing by itself takes the new contents at once, so a chapter that moved and changed is found at its new place only with a network: waiting there would hide the new contents until every chapter had been read. A server without content addresses for lists still works: its lists are fetched again after each publication, and the old ones serve until then. An update that stops between two steps can leave bodies that nothing names; they take space until the next manifest.

See [content replica](../architecture/content-replica.md), [cache retention](../domains/cache-retention.md) and [connectivity](../domains/connectivity.md).
