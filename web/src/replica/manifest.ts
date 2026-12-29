import { applyCachedDelta, rewriteTotals } from "./agg.ts";
import { audioInUse } from "./audio-in-use.ts";
import { forEachCursor, idbRequest, withTxn } from "./idb.ts";
import { mutateWorklistInTxn, withWorklistLock } from "./worklist.ts";
import { forgetKnownBodies } from "./known-bodies.ts";
import { nativeAudioCacheAvailable } from "./media-bridge.ts";
import { adoptPathIndex, indexedRoot } from "./path-index.ts";
import { currentReplicaPolicy } from "./policy.ts";
import {
  type BlobRecord,
  type Manifest,
  MANIFEST_PROTOCOL_VERSION,
  META_PENDING_ROOT,
  META_PROTOCOL_VERSION,
  META_ROOT,
  type MetaRecord,
  type PathRecord,
  type PendingRoot,
  type PinnedFlag,
  type PresentFlag,
  protocolError,
  protocolTooNew,
  type Resource,
  STORE_AGG,
  STORE_BLOBS,
  STORE_META,
  STORE_PATHS,
  isAudioKind,
} from "./schema.domain.ts";
import { awaitsBodies, neverServed, planUpdate } from "./update.domain.ts";
import { postEvictions } from "./worklist-evictions.ts";

export {
  allPathRecords,
  normalizeReplicaUrl,
  onPathIndexAdopted,
  onPathsUpdated,
  pathRecordByUrl,
  pathRecordForHash,
  resetPathIndex,
} from "./path-index.ts";

export function rejectNewerProtocol(version: number): void {
  if (protocolTooNew(version)) throw protocolError(version);
}

export function parseRoot(json: string): { protocol_version: number; root: string } {
  const raw: unknown = JSON.parse(json);
  if (!raw || typeof raw !== "object") throw new Error("root parse: not an object");
  const rec = raw as Record<string, unknown>;
  const protocol_version = typeof rec["protocol_version"] === "number"
    ? rec["protocol_version"]
    : MANIFEST_PROTOCOL_VERSION;
  rejectNewerProtocol(protocol_version);
  if (typeof rec["root"] !== "string") throw new Error("root parse: missing root");
  return { protocol_version, root: rec["root"] };
}

export function parseManifest(json: string): Manifest {
  const raw: unknown = JSON.parse(json);
  if (!raw || typeof raw !== "object") {
    throw new Error("manifest parse: not an object");
  }
  const rec = raw as Record<string, unknown>;
  const protocol_version = typeof rec["protocol_version"] === "number"
    ? rec["protocol_version"]
    : MANIFEST_PROTOCOL_VERSION;
  rejectNewerProtocol(protocol_version);
  if (typeof rec["root"] !== "string") {
    throw new Error("manifest parse: missing root");
  }
  const resourcesIn = rec["resources"];
  if (!Array.isArray(resourcesIn)) {
    throw new Error("manifest parse: missing resources");
  }
  const resources: Resource[] = [];
  for (const item of resourcesIn) {
    // An entry that cannot be read would look like a resource the server
    // dropped, so nothing of such a manifest is applied.
    if (!item || typeof item !== "object") throw new Error("manifest parse: bad resource");
    const r = item as Record<string, unknown>;
    if (
      typeof r["path"] !== "string" ||
      typeof r["hash"] !== "string" ||
      typeof r["kind"] !== "string" ||
      typeof r["url"] !== "string"
    ) {
      throw new Error("manifest parse: bad resource");
    }
    const bytes = typeof r["bytes"] === "number" ? r["bytes"] : 0;
    resources.push({
      path: r["path"],
      hash: r["hash"],
      kind: r["kind"],
      bytes,
      url: r["url"],
    });
  }
  return { protocol_version, root: rec["root"], resources };
}

function flagMax(old: number, incoming: number): PresentFlag | PinnedFlag {
  return (old > incoming ? old : incoming) as PresentFlag | PinnedFlag;
}

function mergeBlob(old: BlobRecord, resource: Resource): BlobRecord | null {
  // Same hash, same metadata: pinned/present are max(old, 0) == old, so the
  // row is unchanged. Skip the put rather than rewriting every stored body on
  // each deploy.
  if (old.kind === resource.kind && old.bytes === resource.bytes) return null;
  const next: BlobRecord = {
    hash: resource.hash,
    kind: resource.kind,
    bytes: resource.bytes,
    pinned: flagMax(old.pinned, 0) as PinnedFlag,
    mtime: old.mtime,
    present: flagMax(old.present, 0) as PresentFlag,
  };
  if (old.data !== undefined) next.data = old.data;
  if (old.voice !== undefined) next.voice = old.voice;
  return next;
}

/** What the update needs to know of a stored row, without its body. */
type StoredRow = Pick<BlobRecord, "hash" | "kind" | "bytes" | "pinned" | "present">;

function sameVersion(a: PathRecord["next"], b: PathRecord["next"]): boolean {
  if (!a || !b) return a === b;
  return a.hash === b.hash && a.kind === b.kind && a.bytes === b.bytes && a.url === b.url;
}

function sameRecord(a: PathRecord, b: PathRecord): boolean {
  return sameVersion(a, b) && sameVersion(a.next, b.next) &&
    a.unlisted === b.unlisted && a.madeFor === b.madeFor;
}

/** A server that lost its catalog answers with an empty library. Taking that
 *  for "every book was removed" would empty every device that asks. */
function namesNoContent(manifest: Manifest): boolean {
  return manifest.resources.every((resource) => resource.kind === "list");
}

/**
 * Take over what the server publishes. Nothing that is stored and still useful
 * goes: a path keeps its stored version until the new one is stored
 * (`planUpdate`), and only bodies that no path names any more are deleted.
 * `present`/`pinned` of a stored row never drop.
 */
export async function applyDag(manifest: Manifest): Promise<void> {
  rejectNewerProtocol(manifest.protocol_version);
  const resources = manifest.resources.filter((resource) => !neverServed(resource));
  const byHash = new Map<string, Resource>();
  for (const resource of resources) {
    if (!byHash.has(resource.hash)) byHash.set(resource.hash, resource);
  }
  const complete = currentReplicaPolicy().mode === "eager";
  // Without an audio store nothing would ever consume these evictions.
  const queueEvictions = nativeAudioCacheAvailable();

  await withWorklistLock(async () => {
    const applied = await withTxn(
      [STORE_BLOBS, STORE_PATHS, STORE_AGG, STORE_META],
      "readwrite",
      async (txn) => {
        const blobs = txn.objectStore(STORE_BLOBS);
        const paths = txn.objectStore(STORE_PATHS);
        const meta = txn.objectStore(STORE_META);
        const now = Date.now();

        const previous = new Map<string, PathRecord>();
        await forEachCursor<PathRecord>(paths, null, (rec) => {
          previous.set(rec.path, rec);
        });
        if (previous.size > 0 && namesNoContent(manifest)) {
          throw new Error("manifest names no content; the stored library stands");
        }

        const rows = new Map<string, StoredRow>();
        await forEachCursor<BlobRecord>(blobs, null, async (value) => {
          const { hash, kind, bytes, pinned, present } = value;
          rows.set(hash, { hash, kind, bytes, pinned, present });
          const resource = byHash.get(hash);
          const next = resource && mergeBlob(value, resource);
          if (!next) return;
          await idbRequest(blobs.put(next));
          await applyCachedDelta(txn, value, next);
        });

        const records = planUpdate(
          previous,
          resources,
          (hash) => rows.get(hash)?.present === 1,
          // Adoption reads what the chapters name, and takes over the rest.
          { complete, images: () => undefined, givenUp: () => false, inUse: audioInUse() },
        );

        const named = new Set<string>();
        for (const rec of records.values()) {
          named.add(rec.hash);
          if (rec.next) named.add(rec.next.hash);
        }
        const droppedAudio: string[] = [];
        const droppedBodies: string[] = [];
        for (const row of rows.values()) {
          if (named.has(row.hash)) continue;
          (isAudioKind(row.kind) ? droppedAudio : droppedBodies).push(row.hash);
          void blobs.delete(row.hash);
          await applyCachedDelta(txn, row, undefined);
        }

        for (const [hash, resource] of byHash) {
          if (rows.has(hash)) continue;
          // Queued, not awaited: a failed put aborts the transaction, and a
          // round trip per resource kept the stores locked against chapter
          // reads for the whole corpus.
          void blobs.put({
            hash,
            kind: resource.kind,
            bytes: resource.bytes,
            pinned: 0,
            mtime: now,
            present: 0,
          } satisfies BlobRecord);
        }

        // Rewrite only the paths that changed; a deploy usually touches a
        // handful of the corpus's resources.
        for (const rec of records.values()) {
          const old = previous.get(rec.path);
          if (!old || !sameRecord(old, rec)) void paths.put(rec);
        }
        for (const path of previous.keys()) if (!records.has(path)) void paths.delete(path);

        await rewriteTotals(txn, resources);
        await writeRoot(meta, manifest.root, awaitsBodies(records.values()));
        await idbRequest(
          meta.put({
            key: META_PROTOCOL_VERSION,
            value: manifest.protocol_version,
          } satisfies MetaRecord),
        );
        const evictions = queueEvictions ? droppedAudio : [];
        await mutateWorklistInTxn(txn, (wl) => {
          for (const hash of evictions) {
            if (!wl.evict.includes(hash)) wl.evict.push(hash);
          }
          const dropped = new Set(droppedAudio);
          wl.fetch = wl.fetch.filter((item) => !dropped.has(item.hash));
        });
        return { records, evictions, droppedBodies };
      },
    );

    forgetKnownBodies(applied.droppedBodies);
    adoptPathIndex(applied.records.values(), manifest.root);
    await postEvictions(applied.evictions);
  });
}

/** Record the applied root. While bodies of it are missing it stands beside the
 *  previous one, which is what an older bundle reads: it then sees that its
 *  library is behind, instead of taking the stored versions for current. */
export async function writeRoot(
  meta: IDBObjectStore,
  root: string,
  incomplete: boolean,
): Promise<void> {
  if (!incomplete) {
    await idbRequest(meta.put({ key: META_ROOT, value: root } satisfies MetaRecord));
    await idbRequest(meta.delete(META_PENDING_ROOT));
    return;
  }
  const from = rootValue(await idbRequest(meta.get(META_ROOT) as IDBRequest<MetaRecord | undefined>));
  const value: PendingRoot = { from, root };
  await idbRequest(meta.put({ key: META_PENDING_ROOT, value } satisfies MetaRecord));
}

const rootValue = (rec: MetaRecord | undefined): string | null =>
  typeof rec?.value === "string" ? rec.value : null;

/** The root last applied here, or null when a manifest must be fetched in full. */
export async function readRootFrom(meta: IDBObjectStore): Promise<string | null> {
  const [complete, pending] = await Promise.all([
    idbRequest(meta.get(META_ROOT) as IDBRequest<MetaRecord | undefined>),
    idbRequest(meta.get(META_PENDING_ROOT) as IDBRequest<MetaRecord | undefined>),
  ]);
  const base = rootValue(complete);
  const value = pending?.value;
  if (typeof value !== "object" || value === null) return base;
  const { from, root } = value as Partial<PendingRoot>;
  return from === base && typeof root === "string" ? root : null;
}

export async function hydratePathIndex(): Promise<void> {
  const records: PathRecord[] = [];
  const root = await withTxn([STORE_PATHS, STORE_META], "readonly", async (txn) => {
    await forEachCursor<PathRecord>(txn.objectStore(STORE_PATHS), null, (value) => {
      records.push(value);
    });
    return await readRootFrom(txn.objectStore(STORE_META));
  });
  adoptPathIndex(records, root);
}

let rereading: Promise<boolean> | undefined;

/** Read the index again when another tab applied a manifest since. Whether it
 *  did; shared, because every image of a chapter may ask at once. */
export function rereadStaleIndex(): Promise<boolean> {
  rereading ??= (async () => {
    if (await readRoot() === indexedRoot()) return false;
    // Not while a manifest is being applied here: its index is the newer one.
    return await withWorklistLock(async () => {
      if (await readRoot() !== indexedRoot()) await hydratePathIndex();
      return true;
    });
  })().finally(() => {
    rereading = undefined;
  });
  return rereading;
}

export async function readRoot(): Promise<string | null> {
  return withTxn([STORE_META], "readonly", (txn) => readRootFrom(txn.objectStore(STORE_META)));
}
