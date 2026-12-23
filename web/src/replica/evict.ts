import { applyCachedDelta } from "./agg.ts";
import { forEachCursor, withTxn } from "./idb.ts";
import { forgetKnownBodies } from "./known-bodies.ts";
import {
  type BlobRecord,
  GC_BATCH,
  INDEX_LRU,
  isAudioKind,
  STORE_AGG,
  STORE_BLOBS,
} from "./schema.domain.ts";

export function unpinnedLruRange(): IDBKeyRange {
  return IDBKeyRange.bound([0, 0], [0, Number.MAX_SAFE_INTEGER]);
}

/** Per-file LRU, pin-exempt, bounded cursor. Quota recovery is image/text only.
 *  Placeholder rows (present=0) hold no body, so deleting them frees nothing and
 *  only loses the DAG metadata; they are skipped. */
export async function evictUnpinnedLru(opts?: {
  limit?: number;
}): Promise<number> {
  const limit = opts?.limit ?? GC_BATCH;
  const pending: BlobRecord[] = [];
  await withTxn(
    [STORE_BLOBS, STORE_AGG],
    "readwrite",
    async (txn) => {
      const store = txn.objectStore(STORE_BLOBS);
      const index = store.index(INDEX_LRU);
      await forEachCursor<BlobRecord>(index, unpinnedLruRange(), (value, cursor) => {
        if (pending.length >= limit) return false;
        if (value.pinned === 1 || isAudioKind(value.kind)) return true;
        if (value.present !== 1) return true;
        pending.push(value);
        cursor.delete();
        return true;
      });
      for (const rec of pending) {
        await applyCachedDelta(txn, rec, undefined);
      }
    },
  );
  forgetKnownBodies(pending.map((rec) => rec.hash));
  return pending.length;
}
