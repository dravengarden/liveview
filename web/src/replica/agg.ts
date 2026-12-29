import {
  AGG_ALL,
  AGG_AUDIO,
  AGG_ARTWORK,
  AGG_TEXT,
  type AggKind,
  type AggRecord,
  type BlobRecord,
  emptyAgg,
  STORE_AGG,
  aggKindOf,
  type ReplicaStats,
} from "./schema.domain.ts";
import { idbRequest, openReplicaDb, withTxn } from "./idb.ts";

const AGG_KINDS: AggKind[] = [AGG_ALL, AGG_AUDIO, AGG_TEXT, AGG_ARTWORK];

export async function readAgg(kind: string): Promise<AggRecord> {
  return withTxn([STORE_AGG], "readonly", async (txn) => {
    return await loadAgg(txn, kind);
  });
}

export async function replicaStats(): Promise<ReplicaStats> {
  const all = await readAgg(AGG_ALL);
  const audio = await readAgg(AGG_AUDIO);
  return {
    cached: all.cachedCount,
    total: all.totalCount,
    cachedBytes: all.cachedBytes,
    totalBytes: all.totalBytes,
    audioCached: audio.cachedCount,
    audioBytes: audio.cachedBytes,
    audioPinnedBytes: audio.pinnedBytes,
  };
}

/** Non-audio Downloads numerator/denominator (text + artwork). */
export async function contentReplicaStats(): Promise<{
  cached: number;
  total: number;
  cachedBytes: number;
  totalBytes: number;
}> {
  const text = await readAgg(AGG_TEXT);
  const art = await readAgg(AGG_ARTWORK);
  return {
    cached: text.cachedCount + art.cachedCount,
    total: text.totalCount + art.totalCount,
    cachedBytes: text.cachedBytes + art.cachedBytes,
    totalBytes: text.totalBytes + art.totalBytes,
  };
}

export async function loadAgg(
  txn: IDBTransaction,
  kind: string,
): Promise<AggRecord> {
  const store = txn.objectStore(STORE_AGG);
  const row = await idbRequest(store.get(kind) as IDBRequest<AggRecord | undefined>);
  return row ?? emptyAgg(kind);
}

async function putAgg(txn: IDBTransaction, row: AggRecord): Promise<void> {
  await idbRequest(txn.objectStore(STORE_AGG).put(row));
}

/** What the totals need of a row; its body is not among it. */
type Weighed = Pick<BlobRecord, "kind" | "bytes" | "present" | "pinned">;

function cachedWeight(rec: Weighed | undefined): {
  count: number;
  bytes: number;
  pinnedBytes: number;
} {
  if (!rec || rec.present !== 1) {
    return { count: 0, bytes: 0, pinnedBytes: 0 };
  }
  return {
    count: 1,
    bytes: rec.bytes,
    pinnedBytes: rec.pinned === 1 ? rec.bytes : 0,
  };
}

/** Update cached* in the same txn as the put/delete/present flip. */
export async function applyCachedDelta(
  txn: IDBTransaction,
  oldRec: Weighed | undefined,
  newRec: Weighed | undefined,
): Promise<void> {
  await applyCachedChanges(txn, [[oldRec, newRec]]);
}

/** As {@link applyCachedDelta} for several rows, each `[before, after]`, with one
 *  write for each total. */
export async function applyCachedChanges(
  txn: IDBTransaction,
  changes: readonly (readonly [Weighed | undefined, Weighed | undefined])[],
): Promise<void> {
  const sums = new Map<AggKind, ReturnType<typeof cachedWeight>>();
  const add = (rec: Weighed | undefined, sign: 1 | -1): void => {
    if (!rec) return;
    const { count, bytes, pinnedBytes } = cachedWeight(rec);
    for (const kind of [AGG_ALL, aggKindOf(rec.kind)] as const) {
      const sum = sums.get(kind) ?? { count: 0, bytes: 0, pinnedBytes: 0 };
      sums.set(kind, {
        count: sum.count + sign * count,
        bytes: sum.bytes + sign * bytes,
        pinnedBytes: sum.pinnedBytes + sign * pinnedBytes,
      });
    }
  };
  for (const [before, after] of changes) {
    add(before, -1);
    add(after, 1);
  }
  for (const [kind, { count, bytes, pinnedBytes }] of sums) {
    if (count === 0 && bytes === 0 && pinnedBytes === 0) continue;
    const row = await loadAgg(txn, kind);
    row.cachedCount += count;
    row.cachedBytes += bytes;
    row.pinnedBytes += pinnedBytes;
    await putAgg(txn, row);
  }
}

/** Totals come from the DAG, never from puts. Counted once per hash: cached*
 *  is per blob row, so several paths sharing one blob must not inflate the
 *  denominator past what can ever be cached. */
export async function rewriteTotals(
  txn: IDBTransaction,
  resources: readonly { hash: string; kind: string; bytes: number }[],
): Promise<void> {
  await writeTotals(txn, dagTotals(resources));
}

type Totals = Record<AggKind, { count: number; bytes: number }>;

function dagTotals(
  resources: Iterable<{ hash: string; kind: string; bytes: number }>,
): Totals {
  const next: Totals = {
    [AGG_ALL]: { count: 0, bytes: 0 },
    [AGG_AUDIO]: { count: 0, bytes: 0 },
    [AGG_TEXT]: { count: 0, bytes: 0 },
    [AGG_ARTWORK]: { count: 0, bytes: 0 },
  };
  const seen = new Set<string>();
  for (const resource of resources) {
    if (seen.has(resource.hash)) continue;
    seen.add(resource.hash);
    const cat = aggKindOf(resource.kind);
    next[cat].count += 1;
    next[cat].bytes += resource.bytes;
    next[AGG_ALL].count += 1;
    next[AGG_ALL].bytes += resource.bytes;
  }
  return next;
}

async function writeTotals(
  txn: IDBTransaction,
  next: Totals,
): Promise<boolean> {
  let changed = false;
  for (const kind of AGG_KINDS) {
    const row = await loadAgg(txn, kind);
    if (
      row.totalCount === next[kind].count && row.totalBytes === next[kind].bytes
    ) continue;
    row.totalCount = next[kind].count;
    row.totalBytes = next[kind].bytes;
    await putAgg(txn, row);
    changed = true;
  }
  return changed;
}

/** Re-derive the totals from the hydrated path index. Totals are otherwise
 *  rewritten only when a new root is applied, so rows written by an older
 *  counting rule would stay stale until the next deploy. One pass over the
 *  in-memory index and at most four row writes; returns whether any changed. */
export async function reconcileTotals(
  resources: Iterable<{ hash: string; kind: string; bytes: number }>,
): Promise<boolean> {
  const next = dagTotals(resources);
  return await withTxn(
    [STORE_AGG],
    "readwrite",
    (txn) => writeTotals(txn, next),
  );
}

export async function ensureAggRows(): Promise<void> {
  await openReplicaDb();
  await withTxn([STORE_AGG], "readwrite", async (txn) => {
    for (const kind of AGG_KINDS) {
      const row = await loadAgg(txn, kind);
      await putAgg(txn, row);
    }
  });
}
