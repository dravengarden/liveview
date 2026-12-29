import { applyCachedDelta, readAgg } from "./agg.ts";
import { forEachCursor, idbRequest, withTxn } from "./idb.ts";
import { enqueueCacheDelete } from "./media-bridge.ts";
import { updatePathIndex } from "./path-index.ts";
import { currentReplicaPolicy } from "./policy.ts";
import {
  AGG_AUDIO,
  type BlobRecord,
  INDEX_LRU,
  isAudioKind,
  type PathRecord,
  STORE_AGG,
  STORE_BLOBS,
  STORE_META,
  STORE_PATHS,
} from "./schema.domain.ts";
import { postEvictions } from "./worklist-evictions.ts";
import { mutateWorklistInTxn, withWorklistLock } from "./worklist.ts";

function unpinnedLruRange(): IDBKeyRange {
  return IDBKeyRange.bound([0, 0], [0, Number.MAX_SAFE_INTEGER]);
}

/** Audio the server lists no more. Nothing could bring it back, so no limit
 *  removes it; only the reader does (`removeKeptAudio`). Read in the transaction
 *  that decides, because another tab may know more than this one's index. */
async function keptAudioHashes(txn: IDBTransaction): Promise<Set<string>> {
  const kept = new Set<string>();
  await forEachCursor<PathRecord>(txn.objectStore(STORE_PATHS), null, (rec) => {
    if (rec.unlisted && isAudioKind(rec.kind)) kept.add(rec.hash);
  });
  return kept;
}

/** Remove stored audio, least recently played first, until `bytes` are free.
 *  Pinned and unlisted audio stays. Native only deletes files when TS calls
 *  cacheDelete — native never GCs on its own.
 *
 *  Only rows that are actually cached (present=1) count. An evicted row stays
 *  as a present=0 placeholder so a later re-download's cacheProgress can flip
 *  it back through setPresent. */
export async function freeAudio(bytes: number): Promise<number> {
  const pending: BlobRecord[] = [];
  let over = bytes;
  if (over <= 0) return 0;
  await withTxn(
    [STORE_BLOBS, STORE_PATHS, STORE_AGG],
    "readwrite",
    async (txn) => {
      const kept = await keptAudioHashes(txn);
      const store = txn.objectStore(STORE_BLOBS);
      const index = store.index(INDEX_LRU);
      await forEachCursor<BlobRecord>(index, unpinnedLruRange(), (value) => {
        if (over <= 0) return false;
        if (value.pinned === 1 || !isAudioKind(value.kind) || kept.has(value.hash)) return true;
        if (value.present !== 1) return true;
        pending.push(value);
        over -= value.bytes;
        return true;
      });
      for (const rec of pending) {
        const next: BlobRecord = { ...rec, present: 0 };
        await idbRequest(store.put(next));
        await applyCachedDelta(txn, rec, next);
      }
    },
  );
  for (const rec of pending) enqueueCacheDelete(rec.hash);
  return pending.length;
}

/** User-facing audio cap. */
export async function evictUnpinnedAudioToFit(capBytes: number): Promise<number> {
  if (capBytes <= 0) return 0;
  return await freeAudio((await readAgg(AGG_AUDIO)).cachedBytes - capBytes);
}

/** Bytes of audio that only this device still has. */
export async function keptAudioBytes(): Promise<number> {
  return await withTxn([STORE_BLOBS, STORE_PATHS], "readonly", async (txn) => {
    let bytes = 0;
    for (const hash of await keptAudioHashes(txn)) {
      const row = await idbRequest(
        txn.objectStore(STORE_BLOBS).get(hash) as IDBRequest<BlobRecord | undefined>,
      );
      if (row?.present === 1) bytes += row.bytes;
    }
    return bytes;
  });
}

/** The reader gives up the audio that the server lists no more. */
export async function removeKeptAudio(): Promise<void> {
  await withWorklistLock(async () => {
    const audio: string[] = [];
    const dropped: PathRecord[] = [];
    await withTxn([STORE_BLOBS, STORE_PATHS, STORE_AGG, STORE_META], "readwrite", async (txn) => {
      const blobs = txn.objectStore(STORE_BLOBS);
      const others = new Set<string>();
      await forEachCursor<PathRecord>(txn.objectStore(STORE_PATHS), null, (rec) => {
        if (rec.unlisted && (rec.kind === "audio" || rec.kind === "marks")) {
          dropped.push(rec);
          return;
        }
        others.add(rec.hash);
        if (rec.next) others.add(rec.next.hash);
      });
      if (dropped.length === 0) return;
      for (const rec of dropped) {
        void txn.objectStore(STORE_PATHS).delete(rec.path);
        if (others.has(rec.hash)) continue;
        const row = await idbRequest(blobs.get(rec.hash) as IDBRequest<BlobRecord | undefined>);
        if (!row) continue;
        void blobs.delete(rec.hash);
        await applyCachedDelta(txn, row, undefined);
        if (isAudioKind(rec.kind)) audio.push(rec.hash);
      }
      await mutateWorklistInTxn(txn, (wl) => {
        wl.evict.push(...audio.filter((hash) => !wl.evict.includes(hash)));
      });
    });
    updatePathIndex(dropped.map(({ path }) => ({ path, record: undefined })));
    await postEvictions(audio);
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
