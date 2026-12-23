import { idbRequest, withTxn } from "./idb.ts";
import { INDEX_BY_KIND, INDEX_PRESENT, STORE_BLOBS } from "./schema.domain.ts";

/**
 * Session-local hint of non-audio hashes whose body is known to be stored, so
 * the eager-fill scan does not re-read every body on each pass. It is only a
 * skip hint: a stale entry (e.g. a body evicted by another context) delays an
 * eager refetch until the next launch, while reads still fall back to network.
 */
const knownBodies = new Set<string>();

export function bodyKnownPresent(hash: string): boolean {
  return knownBodies.has(hash);
}

export function noteBodyPresent(hash: string): void {
  knownBodies.add(hash);
}

/** Drop one hash whose row this context just rewrote or deleted. Unlike
 *  {@link forgetKnownBodies} it does not invalidate a seed read in flight. */
export function dropKnownBody(hash: string): void {
  knownBodies.delete(hash);
}

export function forgetKnownBodies(hashes: Iterable<string>): void {
  forgetEpoch++;
  for (const hash of hashes) knownBodies.delete(hash);
}

export function resetKnownBodies(): void {
  forgetEpoch++;
  knownBodiesSeeded = false;
  knownBodies.clear();
}

let knownBodiesSeeded = false;
/** Bumped whenever a hash leaves the hint, so a seed read that raced a removal
 *  is discarded instead of re-adding it. */
let forgetEpoch = 0;

/**
 * Fill the hint from the database once per session. Returns whether the hint
 * now reflects every stored body (false when the layout cannot tell). Non-audio `present === 1`
 * means the body is stored (`prepareBlobRecord`), and both index scans read
 * keys only, so a cold start never loads the corpus's bodies just to learn
 * which ones it already has.
 */
export async function seedKnownBodies(): Promise<boolean> {
  if (knownBodiesSeeded) return true;
  const epoch = forgetEpoch;
  const stored = await withTxn([STORE_BLOBS], "readonly", async (txn) => {
    const store = txn.objectStore(STORE_BLOBS);
    if (!store.indexNames.contains(INDEX_PRESENT)) return null;
    const [present, audio] = await Promise.all([
      idbRequest(store.index(INDEX_PRESENT).getAllKeys(IDBKeyRange.only(1))),
      idbRequest(store.index(INDEX_BY_KIND).getAllKeys(IDBKeyRange.only("audio"))),
    ]);
    const audioKeys = new Set(audio);
    return present.filter((key) => !audioKeys.has(key)) as string[];
  });
  if (stored === null || epoch !== forgetEpoch) return false;
  for (const hash of stored) knownBodies.add(hash);
  knownBodiesSeeded = true;
  return true;
}
