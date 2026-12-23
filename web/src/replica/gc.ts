import { applyCachedDelta, readAgg } from "./agg.ts";
import { unpinnedLruRange } from "./evict.ts";
import { forEachCursor, idbRequest, withTxn } from "./idb.ts";
import { enqueueCacheDelete } from "./media-bridge.ts";
import { currentReplicaPolicy } from "./policy.ts";
import {
  AGG_AUDIO,
  type BlobRecord,
  INDEX_LRU,
  isAudioKind,
  STORE_AGG,
  STORE_BLOBS,
} from "./schema.domain.ts";

/** User-facing audio cap: per-file LRU, pinned-exempt. Native only deletes
 *  files when TS calls cacheDelete — native never GCs on its own.
 *
 *  Only rows that are actually cached (present=1) count toward the cap. An
 *  evicted row stays as a present=0 placeholder so a later re-download's
 *  cacheProgress can flip it back through setPresent. */
export async function evictUnpinnedAudioToFit(capBytes: number): Promise<number> {
  if (capBytes <= 0) return 0;
  const audio = await readAgg(AGG_AUDIO);
  let over = audio.cachedBytes - capBytes;
  if (over <= 0) return 0;
  const pending: BlobRecord[] = [];
  await withTxn(
    [STORE_BLOBS, STORE_AGG],
    "readwrite",
    async (txn) => {
      const store = txn.objectStore(STORE_BLOBS);
      const index = store.index(INDEX_LRU);
      await forEachCursor<BlobRecord>(index, unpinnedLruRange(), (value) => {
        if (over <= 0) return false;
        if (value.pinned === 1 || !isAudioKind(value.kind)) return true;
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
