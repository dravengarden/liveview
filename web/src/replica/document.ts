// Read a single committed edition of the document and all its dependencies.
// The block index is deliberately absent from this transaction.
import { idbRequest, withTxn } from "./idb.ts";
import { answered } from "./local-answer.ts";
import { pathRecord } from "./path-index.ts";
import { replicaUsable } from "./policy.ts";
import { fetchListed } from "./resolve.ts";
import { type BlobRecord, STORE_BLOBS } from "./schema.domain.ts";
import { groupPaths, listedVersion } from "./update.domain.ts";

export interface StoredDocument {
  hash: string;
  data: ArrayBuffer;
  files: ReadonlyMap<string, ArrayBuffer>;
}

export function hasPublished(path: string, rendition: string, lang: string): boolean {
  const [book, ...file] = path.split("/");
  return replicaUsable() && !!pathRecord(`${book}/${rendition}/${lang}/${file.join("/")}#document`);
}

export async function storedDocument(path: string): Promise<StoredDocument | undefined> {
  if (!replicaUsable()) return undefined;
  const page = pathRecord(`${path}#document`);
  if (!page?.dependencies) return undefined;
  const hashes = [page.hash, ...page.dependencies];
  const rows = await answered(() => withTxn([STORE_BLOBS], "readonly", (tx) =>
    Promise.all(hashes.map((hash) =>
      idbRequest(tx.objectStore(STORE_BLOBS).get(hash) as IDBRequest<BlobRecord | undefined>)))));
  const files = new Map<string, ArrayBuffer>();
  for (const row of rows) if (row?.present && row.data) files.set(row.hash, row.data);
  const data = files.get(page.hash);
  const complete = hashes.every((hash) => files.has(hash));
  if ((!complete || page.next || page.unlisted || pathRecord(path)?.next) &&
    globalThis.navigator?.onLine !== false) {
    // Lazy tabs have no library fill. A replacement must advance together
    // with its transcript and fallback, even when the publisher rolls back.
    const next = listedVersion(page);
    const paths = page.unlisted || page.next || pathRecord(path)?.next
      ? [...groupPaths(page)] : [page.path];
    if (!page.unlisted) paths.push(...(next.dependencies ?? []).map((h) => `@document/${h}`));
    void Promise.all(paths.map(fetchListed)).catch(() => undefined);
  }
  if (!data || !complete) return undefined;
  files.delete(page.hash);
  return { hash: page.hash, data, files };
}
