import { idbRequest, withTxn } from "./idb.ts";
import { type PathRecord, STORE_PATHS } from "./schema.domain.ts";

/** The record as another tab may have left it since this one read the index;
 *  undefined when it is the same. */
export async function rereadRecord(rec: PathRecord): Promise<PathRecord | undefined> {
  try {
    const stored = await withTxn([STORE_PATHS], "readonly", (txn) =>
      idbRequest(txn.objectStore(STORE_PATHS).get(rec.path) as IDBRequest<PathRecord | undefined>));
    return stored && stored.hash !== rec.hash ? stored : undefined;
  } catch {
    // An IDB failure degrades to what this tab knows, never to a rejected read.
    return undefined;
  }
}
