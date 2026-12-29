// Deleting what no path names any more, in short transactions: they include the
// bodies, so a chapter read waits for the one that is running.

import { applyCachedChanges } from "./agg.ts";
import { audioInUse } from "./audio-in-use.ts";
import { idbRequest, withTxn } from "./idb.ts";
import { forgetKnownBodies } from "./known-bodies.ts";
import { nativeAudioCacheAvailable } from "./media-bridge.ts";
import { readRootFrom } from "./path-store.ts";
import { type BlobRecord, isAudioKind, STORE_AGG, STORE_BLOBS, STORE_META } from "./schema.domain.ts";
import { postEvictions } from "./worklist-evictions.ts";
import { mutateWorklistInTxn } from "./worklist.ts";

const STEP = 20;

/**
 * Delete rows that no path of `root` names, and queue the deletion of audio
 * files. Stops when another tab applies a manifest meanwhile, which may name
 * them again. What an interruption leaves goes with the next update. Call it
 * holding the worklist lock.
 */
export async function dropBodies(hashes: readonly string[], root: string | null): Promise<void> {
  // Without an audio store nothing would ever consume the evictions.
  const queueEvictions = nativeAudioCacheAvailable();
  for (let from = 0; from < hashes.length; from += STEP) {
    // The player may have opened a recording since the update was planned.
    const step = hashes.slice(from, from + STEP).filter((hash) => hash !== audioInUse());
    const audio = await withTxn([STORE_BLOBS, STORE_AGG, STORE_META], "readwrite", async (txn) => {
      const meta = txn.objectStore(STORE_META);
      if (await readRootFrom(meta) !== root) return undefined;
      const blobs = txn.objectStore(STORE_BLOBS);
      const rows = (await Promise.all(
        step.map((hash) => idbRequest(blobs.get(hash) as IDBRequest<BlobRecord | undefined>)),
      )).filter((row) => row !== undefined);
      for (const row of rows) void blobs.delete(row.hash);
      await applyCachedChanges(txn, rows.map((row) => [row, undefined]));
      const files = rows.filter((row) => isAudioKind(row.kind)).map((row) => row.hash);
      if (files.length > 0) {
        await mutateWorklistInTxn(txn, (wl) => {
          if (queueEvictions) wl.evict.push(...files.filter((hash) => !wl.evict.includes(hash)));
          wl.fetch = wl.fetch.filter((item) => !files.includes(item.hash));
        });
      }
      return files;
    });
    if (!audio) return;
    forgetKnownBodies(step);
    if (queueEvictions && audio.length > 0) await postEvictions(audio);
  }
}
