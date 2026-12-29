// The stored path records and the root they belong to: read as a whole, written
// in short steps. A chapter read waits for none of it, because no transaction
// here includes the bodies.

import { idbRequest, readAll, withTxn } from "./idb.ts";
import {
  META_PENDING_ROOT,
  META_ROOT,
  type MetaRecord,
  type PathRecord,
  type PendingRoot,
  STORE_META,
  STORE_PATHS,
} from "./schema.domain.ts";
import { groupPaths, type PathChange } from "./update.domain.ts";

/** The root of a library in the middle of an update. No server publishes it, so
 *  after an interruption the manifest is fetched again. */
export const UNDER_WAY = "";

const rootValue = (rec: MetaRecord | undefined): string | null =>
  typeof rec?.value === "string" ? rec.value : null;

const metaValue = (meta: IDBObjectStore, key: string): Promise<MetaRecord | undefined> =>
  idbRequest(meta.get(key) as IDBRequest<MetaRecord | undefined>);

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
  const value: PendingRoot = { from: rootValue(await metaValue(meta, META_ROOT)), root };
  await idbRequest(meta.put({ key: META_PENDING_ROOT, value } satisfies MetaRecord));
}

/** The root last applied here, or null when a manifest must be fetched in full. */
export async function readRootFrom(meta: IDBObjectStore): Promise<string | null> {
  const [complete, pending] = await Promise.all([metaValue(meta, META_ROOT), metaValue(meta, META_PENDING_ROOT)]);
  const base = rootValue(complete);
  const value = pending?.value;
  if (typeof value !== "object" || value === null) return base;
  const { from, root } = value as Partial<PendingRoot>;
  return from === base && typeof root === "string" ? root : null;
}

export async function readRoot(): Promise<string | null> {
  return withTxn([STORE_META], "readonly", (txn) => readRootFrom(txn.objectStore(STORE_META)));
}

export interface StoredPaths {
  readonly records: ReadonlyMap<string, PathRecord>;
  readonly root: string | null;
}

export async function readPaths(): Promise<StoredPaths> {
  return withTxn([STORE_PATHS, STORE_META], "readonly", async (txn) => {
    const records = await readAll<PathRecord>(txn.objectStore(STORE_PATHS), ({ path }) => path);
    return {
      records: new Map(records.map((rec) => [rec.path, rec])),
      root: await readRootFrom(txn.objectStore(STORE_META)),
    };
  });
}

function sameVersion(a: PathRecord["next"], b: PathRecord["next"]): boolean {
  if (!a || !b) return a === b;
  return a.hash === b.hash && a.kind === b.kind && a.mime === b.mime && a.bytes === b.bytes && a.url === b.url &&
    a.recording?.sound === b.recording?.sound && a.recording?.bundle === b.recording?.bundle &&
    a.recording?.durationMs === b.recording?.durationMs && a.dependencies?.join() === b.dependencies?.join();
}

export function sameRecord(a: PathRecord | undefined, b: PathRecord | undefined): boolean {
  if (!a || !b) return a === b;
  return sameVersion(a, b) && sameVersion(a.next, b.next) &&
    a.unlisted === b.unlisted && a.madeFor === b.madeFor;
}

/** Records per transaction. */
const STEP = 100;

const groupOf = ({ record }: PathChange): string | undefined => record && groupPaths(record)[0];

/** Cut into transactions; what must move together is never cut apart. */
export function steps(changes: readonly PathChange[]): readonly (readonly PathChange[])[] {
  const out: PathChange[][] = [];
  let step: PathChange[] = [];
  let last: string | undefined;
  for (const change of changes) {
    const group = groupOf(change);
    if (step.length >= STEP && (group === undefined || group !== last)) {
      out.push(step);
      step = [];
    }
    step.push(change);
    last = group;
  }
  if (step.length > 0) out.push(step);
  return out;
}

/**
 * Write one step, if the library is still the one it was planned for: another
 * tab, of any version, may have changed it since. Whether it was written.
 */
export async function writeStep(
  changes: readonly PathChange[],
  before: ReadonlyMap<string, PathRecord>,
  expected: string | null,
  finish?: (meta: IDBObjectStore) => Promise<void>,
): Promise<boolean> {
  return await withTxn([STORE_PATHS, STORE_META], "readwrite", async (txn) => {
    const paths = txn.objectStore(STORE_PATHS);
    const meta = txn.objectStore(STORE_META);
    if (await readRootFrom(meta) !== expected) return false;
    const untouched = await Promise.all(changes.map(async ({ path, record }) => {
      const old = before.get(path);
      // Only a new manifest adds paths, and that shows in the root.
      if (!old) return true;
      const stored = await idbRequest(paths.get(path) as IDBRequest<PathRecord | undefined>);
      return sameRecord(stored, old) || sameRecord(stored, record);
    }));
    if (untouched.includes(false)) return false;
    for (const { path, record } of changes) {
      if (record) void paths.put(record);
      else void paths.delete(path);
    }
    await finish?.(meta);
    return true;
  });
}
