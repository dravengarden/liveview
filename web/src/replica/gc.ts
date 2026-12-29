import { applyCachedChanges, readAgg } from "./agg.ts";
import { audioRows } from "./blobs.ts";
import { dropBodies } from "./drop-bodies.ts";
import { idbRequest, withTxn } from "./idb.ts";
import { hydratePathIndex } from "./manifest.ts";
import { enqueueCacheDelete } from "./media-bridge.ts";
import { indexedRoot, pathRecordForHash, pathRecords, updatePathIndex } from "./path-index.ts";
import { readPaths, steps, writeStep } from "./path-store.ts";
import { currentReplicaPolicy } from "./policy.ts";
import {
  AGG_AUDIO,
  type BlobRecord,
  isAudioKind,
  type PathRecord,
  STORE_AGG,
  STORE_BLOBS,
  STORE_PATHS,
} from "./schema.domain.ts";
import { withWorklistLock } from "./worklist.ts";

/** Audio the server lists no more. Nothing could bring it back, so no limit
 *  removes it; only the reader does (`removeKeptAudio`). */
const isKept = (rec: PathRecord): boolean => rec.unlisted === 1 && isAudioKind(rec.kind);

/** Rows per transaction. A chapter read waits for the one that is running. */
const STEP = 40;

/** Remove stored audio, least recently played first, until `bytes` are free.
 *  Pinned and unlisted audio stays. Native only deletes files when TS calls
 *  cacheDelete — native never GCs on its own.
 *
 *  Only rows that are actually cached (present=1) count. An evicted row stays
 *  as a present=0 placeholder so a later re-download's cacheProgress can flip
 *  it back through setPresent. */
export async function freeAudio(bytes: number): Promise<number> {
  if (bytes <= 0) return 0;
  // From the store: another tab may know more than this one's index.
  const pathsOf = new Map<string, string[]>();
  const kept = new Set<string>();
  for (const rec of (await readPaths()).records.values()) {
    if (isKept(rec)) kept.add(rec.hash);
    else if (isAudioKind(rec.kind)) pathsOf.set(rec.hash, [...pathsOf.get(rec.hash) ?? [], rec.path]);
  }
  const candidates = (await audioRows())
    .filter((row) => row.pinned === 0 && row.present === 1 && !kept.has(row.hash))
    .sort((a, b) => a.mtime - b.mtime);
  let over = bytes;
  let freed = 0;
  for (let from = 0; from < candidates.length && over > 0; from += STEP) {
    const step = candidates.slice(from, from + STEP);
    const evicted = await withTxn([STORE_BLOBS, STORE_PATHS, STORE_AGG], "readwrite", async (txn) => {
      const blobs = txn.objectStore(STORE_BLOBS);
      const paths = txn.objectStore(STORE_PATHS);
      const out: BlobRecord[] = [];
      let left = over;
      for (const { hash } of step) {
        if (left <= 0) break;
        const [row, ...records] = await Promise.all([
          idbRequest(blobs.get(hash) as IDBRequest<BlobRecord | undefined>),
          ...(pathsOf.get(hash) ?? []).map((path) =>
            idbRequest(paths.get(path) as IDBRequest<PathRecord | undefined>)),
        ]);
        if (row?.pinned !== 0 || row.present !== 1) continue;
        if (records.some((rec) => rec?.hash === hash && isKept(rec))) continue;
        void blobs.put({ ...row, present: 0 } satisfies BlobRecord);
        out.push(row);
        left -= row.bytes;
      }
      await applyCachedChanges(txn, out.map((row) => [row, { ...row, present: 0 }]));
      return out;
    });
    for (const row of evicted) {
      over -= row.bytes;
      freed += 1;
      enqueueCacheDelete(row.hash);
    }
  }
  return freed;
}

/** User-facing audio cap. */
export async function evictUnpinnedAudioToFit(capBytes: number): Promise<number> {
  if (capBytes <= 0) return 0;
  return await freeAudio((await readAgg(AGG_AUDIO)).cachedBytes - capBytes);
}

/** Bytes of audio that only this device still has. */
export async function keptAudioBytes(): Promise<number> {
  const kept = new Set<string>();
  for (const rec of (await readPaths()).records.values()) if (isKept(rec)) kept.add(rec.hash);
  if (kept.size === 0) return 0;
  return (await audioRows()).reduce(
    (bytes, row) => row.present === 1 && kept.has(row.hash) ? bytes + row.bytes : bytes,
    0,
  );
}

/** The reader gives up the audio that the server lists no more. */
export async function removeKeptAudio(): Promise<void> {
  await withWorklistLock(async () => {
    await hydratePathIndex();
    const root = indexedRoot();
    const dropped = [...pathRecords().values()].filter((rec) =>
      rec.unlisted && (rec.kind === "audio" || rec.kind === "marks"));
    for (const step of steps(dropped.map(({ path }) => ({ path, record: undefined })))) {
      if (!await writeStep(step, pathRecords(), root)) break;
      updatePathIndex(step);
    }
    await dropBodies(dropped.map(({ hash }) => hash).filter((hash) => !pathRecordForHash(hash)), root);
  });
}

let evictTimer: ReturnType<typeof globalThis.setTimeout> | undefined;

/** Coalesce cap eviction across a burst of cacheProgress events. */
export function scheduleEvictUnpinnedAudioToFit(): void {
  if (evictTimer !== undefined) return;
  evictTimer = globalThis.setTimeout(() => {
    evictTimer = undefined;
    void evictUnpinnedAudioToFit(currentReplicaPolicy().capBytes).catch(
      (error: unknown) => {
        console.warn("replica: audio cap eviction failed", error);
      },
    );
  }, 200);
}
