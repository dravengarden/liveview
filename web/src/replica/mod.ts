import { reconcileTotals, replicaStats as readReplicaStats } from "./agg.ts";
import {
  getBlob,
  hasBlob,
  putBlob,
  setPinned,
} from "./blobs.ts";
import {
  closeReplicaDb,
  deleteReplicaDb,
  forEachCursor,
  idbRequest,
  openReplicaDb,
  withTxn,
} from "./idb.ts";
import {
  allPathRecords,
  applyDag,
  hydratePathIndex,
  pathRecordForHash,
  resetPathIndex,
} from "./manifest.ts";
import { scheduleAdoption } from "./adopt.ts";
import { noticeEviction } from "./evicted.ts";
import { scheduleEvictUnpinnedAudioToFit } from "./gc.ts";
import { resetKnownBodies } from "./known-bodies.ts";
import {
  applyCellularPolicy,
  enqueueCacheFromUrl,
  installMediaBridge,
} from "./media-bridge.ts";
import { loadPolicy, persistPolicy } from "./policy.ts";
import { resetArtworkObjectUrls } from "./resolve.ts";
import {
  APM_MAX_ROWS,
  type ApmRecord,
  type DataMode,
  INDEX_APM_TS,
  isAudioKind,
  STORE_APM,
} from "./schema.domain.ts";
import {
  replayWorklist,
  replicaRemoteBase,
  resetFillState,
  setReplicaRemote,
} from "./sync.ts";
import { listedVersion } from "./update.domain.ts";
import { joinRemoteUrl } from "./worker.ts";
import { installReplicaSpike } from "./spike.ts";

export { applyDag, getBlob, hasBlob, joinRemoteUrl, putBlob };
export { parseManifest, parseRoot, rejectNewerProtocol } from "./manifest.ts";
export { replicaWorkerInitMessage } from "./worker.ts";
export { runReplicaSpike, SPIKE_EVAL_JS } from "./spike.ts";
export {
  disableReplica,
  enableReplica,
  loadPolicy,
  persistBodyForKind,
  persistPolicy,
  replicaUsable,
  setPersistFullSizeArtwork,
} from "./policy.ts";
export {
  enqueueEvict,
  enqueueFetch,
  getWorklist,
  setWorklist,
} from "./worklist.ts";
export {
  evictUnpinnedAudioToFit,
  keptAudioBytes,
  removeKeptAudio,
  scheduleEvictUnpinnedAudioToFit,
} from "./gc.ts";
export { type Edition, fileType, listsFile, storedFile } from "./files.ts";
export { libraryEvicted } from "./evicted.ts";
export { storageFull } from "./storage.ts";
export {
  deleteBlob,
  getBlobRecord,
  prepareBlobRecord,
  setPresent,
} from "./blobs.ts";
export { runWithTimeBudget, spawnReplicaWorker } from "./worker.ts";
export {
  enqueueMissingAudio,
  pauseReplicaFill,
  pullMissingTextArt,
  retryFill,
  setReplicaRemote,
  storedTextPaths,
} from "./sync.ts";
export {
  artworkBlobSrc,
  cacheReplicaMetadata,
  fetchServerRoot,
  materializeArtworkSrc,
  refreshReplicaManifest,
  replicaAppliedRoot,
  replicaAudioIndex,
  replicaCacheStats,
  replicaContentFetch,
  replicaFetchBudgetMs,
  replicaIsOffline,
  setReplicaOfflineProbe,
  STALE_HEADER,
} from "./resolve.ts";
export { currentReplicaPolicy } from "./policy.ts";
export type {
  BlobRecord,
  DataMode,
  Manifest,
  ReplicaPolicy,
  ReplicaStats,
  Resource,
  Worklist,
} from "./schema.domain.ts";
export type {
  ReplicaAudioResource,
  ReplicaContentFetchOpts,
} from "./resolve.ts";

export function replicaStats(): ReturnType<typeof readReplicaStats> {
  return readReplicaStats();
}

export async function drainApmEvents(limit: number): Promise<unknown[]> {
  const cap = Math.max(1, Math.min(limit, 500));
  return withTxn([STORE_APM], "readonly", async (txn) => {
    const index = txn.objectStore(STORE_APM).index(INDEX_APM_TS);
    const out: unknown[] = [];
    await forEachCursor<ApmRecord>(index, null, (value) => {
      if (out.length >= cap) return false;
      out.push(value.body);
      return true;
    });
    return out;
  });
}

export async function ackApmEvents(ids: readonly string[]): Promise<void> {
  if (ids.length === 0) return;
  await withTxn([STORE_APM], "readwrite", async (txn) => {
    const store = txn.objectStore(STORE_APM);
    for (const id of ids) {
      await idbRequest(store.delete(id));
    }
  });
}

export async function putApmEvent(event: ApmRecord): Promise<boolean> {
  return withTxn([STORE_APM], "readwrite", async (txn) => {
    const store = txn.objectStore(STORE_APM);
    const existing = await idbRequest(
      store.get(event.event_id) as IDBRequest<ApmRecord | undefined>,
    );
    if (existing) return false;
    await idbRequest(store.put(event));
    let count = 0;
    await forEachCursor<ApmRecord>(store, null, () => {
      count += 1;
    });
    if (count <= APM_MAX_ROWS) return true;
    const extra = count - APM_MAX_ROWS;
    let dropped = 0;
    const index = store.index(INDEX_APM_TS);
    await forEachCursor<ApmRecord>(index, null, (_value, cursor) => {
      if (dropped >= extra) return false;
      cursor.delete();
      dropped += 1;
      return true;
    });
    return true;
  });
}

export async function pinAudio(
  hashes: string[],
  remoteBase = replicaRemoteBase(),
): Promise<void> {
  for (const hash of hashes) {
    const rec = pathRecordForHash(hash);
    if (!rec || !isAudioKind(rec.kind)) continue;
    await setPinned(hash, 1);
    const url = joinRemoteUrl(remoteBase, rec.url);
    enqueueCacheFromUrl(hash, url, rec.bytes);
  }
}

let mediaUnsub: (() => void) | null = null;

export async function initReplica(mode?: DataMode, opts?: {
  remoteBase?: string;
  origins?: readonly string[];
}): Promise<void> {
  // Before any IDB work, so a network-only fallback (open failure) still
  // resolves absolute URLs against the chosen remote.
  if (opts?.remoteBase) setReplicaRemote(opts.remoteBase, opts.origins ?? []);
  await openReplicaDb();
  const policy = loadPolicy(mode);
  await persistPolicy(policy);
  if (!policy.wifiOnly) applyCellularPolicy(true);
  else applyCellularPolicy(false);
  if (!mediaUnsub) {
    mediaUnsub = installMediaBridge(() => {
      scheduleAdoption();
      scheduleEvictUnpinnedAudioToFit();
    });
  }
  await hydratePathIndex();
  noticeEviction();
  // Heal totals written under an older counting rule; normally a no-op.
  await reconcileTotals(
    allPathRecords().filter((rec) => !rec.unlisted).map(listedVersion),
  );
  // An update may have been complete when the app was closed.
  scheduleAdoption();
  await replayWorklist();
}

/** Ask the engine to exempt the replica from storage-pressure eviction, so an
 *  offline library is not silently dropped and re-downloaded. Best-effort: an
 *  unsupported engine or a denial keeps the default (evictable) behaviour.
 *  Returns whether storage is persisted afterwards. */
export async function requestPersistentStorage(): Promise<boolean> {
  try {
    const storage = globalThis.navigator?.storage;
    if (!storage?.persist) return false;
    if (await storage.persisted?.()) return true;
    return await storage.persist();
  } catch {
    return false;
  }
}

export async function resetReplica(): Promise<void> {
  resetArtworkObjectUrls();
  resetPathIndex();
  resetKnownBodies();
  resetFillState();
  await deleteReplicaDb();
}

export async function shutdownReplica(): Promise<void> {
  mediaUnsub?.();
  mediaUnsub = null;
  await closeReplicaDb();
}

installReplicaSpike();
