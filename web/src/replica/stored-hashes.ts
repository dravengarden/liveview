import { idbRequest, withTxn } from "./idb.ts";
import { INDEX_PRESENT, STORE_BLOBS } from "./schema.domain.ts";

/** Hashes of the rows, and of those whose body or audio file is stored. */
export interface StoredHashes {
  readonly rows: ReadonlySet<string>;
  readonly present: ReadonlySet<string>;
}

/** Read from keys alone, without a body. The rows without one are few, and an
 *  index answers slower than the store. */
export async function storedHashesIn(blobs: IDBObjectStore): Promise<StoredHashes> {
  // SAFETY: the key of a blob row is its hash.
  const [all, absent] = await Promise.all([
    idbRequest(blobs.getAllKeys()),
    idbRequest(blobs.index(INDEX_PRESENT).getAllKeys(IDBKeyRange.only(0))),
  ]) as [string[], string[]];
  const present = new Set(all);
  for (const hash of absent) present.delete(hash);
  return { rows: new Set(all), present };
}

export function storedHashes(): Promise<StoredHashes> {
  return withTxn([STORE_BLOBS], "readonly", (txn) => storedHashesIn(txn.objectStore(STORE_BLOBS)));
}
