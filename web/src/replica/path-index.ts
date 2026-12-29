// The replica's path records in memory: what every synchronous lookup reads.

import type { BodyVersion, PathRecord, Recording } from "./schema.domain.ts";

let pathIndex = new Map<string, PathRecord>();
let urlIndex = new Map<string, PathRecord>();
/** Each hash with the version it names, served or listed. */
let hashIndex = new Map<string, PathRecord>();
/** How many path versions name a hash; its body is garbage at zero. */
let references = new Map<string, number>();
let root: string | null = null;
const recordings = new Map<string, Map<string, Recording>>();

export function recordedDocuments(book: string): ReadonlyMap<string, Recording> | undefined {
  return recordings.get(book);
}

const formats = new Map<string, number>();

export function listedAudioTypes(): string[] {
  return [...formats.keys()];
}

function countFormat(rec: PathRecord, delta: number): void {
  const listed = rec.next ?? rec;
  if (rec.unlisted || listed.kind !== "audio") return;
  const type = listed.mime ?? "audio/x-caf";
  const count = (formats.get(type) ?? 0) + delta;
  if (count > 0) formats.set(type, count);
  else formats.delete(type);
}

/** Percent-decode so encodeURIComponent reads match DAG URLs. */
export function percentDecode(url: string): string {
  // Blob URLs dominate a production DAG and contain no escapes. Avoid
  // rebuilding every hash URL character by character when adopting an index.
  if (!url.includes("%")) return url;
  let out = "";
  for (let i = 0; i < url.length; i++) {
    const ch = url[i];
    if (ch === "%" && i + 2 < url.length) {
      const hi = Number.parseInt(url.slice(i + 1, i + 3), 16);
      if (!Number.isNaN(hi)) {
        out += String.fromCharCode(hi);
        i += 2;
        continue;
      }
    }
    out += ch ?? "";
  }
  return out;
}

/** Origin-relative path+query, percent-decoded, for by-url lookup. */
export function normalizeReplicaUrl(url: string): string {
  let path = url.trim();
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(path)) {
    try {
      const parsed = new URL(path);
      path = parsed.pathname + parsed.search;
    } catch {
      // keep the raw string
    }
  }
  return percentDecode(path);
}

const versions = (rec: PathRecord): BodyVersion[] => rec.next ? [rec, rec.next] : [rec];

function addRecord(rec: PathRecord): void {
  countFormat(rec, 1);
  if (rec.recording && !rec.unlisted) {
    const book = rec.path.split("/", 1)[0]!;
    const pages = recordings.get(book) ?? new Map<string, Recording>();
    pages.set(rec.path.slice(0, -"#document".length), rec.recording);
    recordings.set(book, pages);
  }
  pathIndex.set(rec.path, rec);
  for (const { hash, kind, bytes, url, mime } of versions(rec)) {
    references.set(hash, (references.get(hash) ?? 0) + 1);
    if (!hashIndex.has(hash)) hashIndex.set(hash, { path: rec.path, hash, kind, bytes, url, ...(mime ? { mime } : {}) });
    const norm = normalizeReplicaUrl(url);
    // Blob URLs name one version and resolve through the hash index.
    if (norm && !norm.startsWith("/api/blob/") && !urlIndex.has(norm)) urlIndex.set(norm, rec);
  }
}

function removeRecord(rec: PathRecord): void {
  countFormat(rec, -1);
  if (rec.recording) recordings.get(rec.path.split("/", 1)[0]!)?.delete(rec.path.slice(0, -"#document".length));
  pathIndex.delete(rec.path);
  for (const { hash, url } of versions(rec)) {
    const left = (references.get(hash) ?? 1) - 1;
    if (left > 0) references.set(hash, left);
    else {
      references.delete(hash);
      hashIndex.delete(hash);
    }
    const norm = normalizeReplicaUrl(url);
    if (urlIndex.get(norm)?.path === rec.path) urlIndex.delete(norm);
  }
}

export function pathRecord(path: string): PathRecord | undefined {
  return pathIndex.get(path);
}

/** The version a hash names, whether it is served or still to be stored. */
export function pathRecordForHash(hash: string): PathRecord | undefined {
  return hashIndex.get(hash);
}

export function pathRecordByUrl(url: string): PathRecord | undefined {
  const norm = normalizeReplicaUrl(url);
  return urlIndex.get(norm) ?? hashIndex.get(norm.replace(/^\/api\/blob\//, ""));
}

export function allPathRecords(): PathRecord[] {
  return [...pathIndex.values()];
}

export function pathRecords(): ReadonlyMap<string, PathRecord> {
  return pathIndex;
}

/** The root these records were applied from. */
export function indexedRoot(): string | null {
  return root;
}

export function resetPathIndex(): void {
  recordings.clear();
  formats.clear();
  pathIndex = new Map();
  urlIndex = new Map();
  hashIndex = new Map();
  references = new Map();
  root = null;
}

const adoptedListeners = new Set<() => void>();
const changedListeners = new Set<(changed: readonly PathRecord[]) => void>();

/** Fires after the whole index is replaced (a manifest was applied, or the
 *  stored index was read at start). */
export function onPathIndexAdopted(fn: () => void): () => void {
  adoptedListeners.add(fn);
  return () => {
    adoptedListeners.delete(fn);
  };
}

/** Fires with the new records when stored paths moved to the version the
 *  server lists. */
export function onPathsUpdated(fn: (changed: readonly PathRecord[]) => void): () => void {
  changedListeners.add(fn);
  return () => {
    changedListeners.delete(fn);
  };
}

export function adoptPathIndex(records: Iterable<PathRecord>, appliedRoot: string | null): void {
  resetPathIndex();
  root = appliedRoot;
  for (const rec of records) addRecord(rec);
  for (const fn of adoptedListeners) fn();
}

/** Replace or drop single records without rebuilding the index. */
export function updatePathIndex(
  changes: readonly { path: string; record: PathRecord | undefined }[],
): void {
  const changed: PathRecord[] = [];
  for (const { path, record } of changes) {
    const old = pathIndex.get(path);
    if (old) removeRecord(old);
    if (!record) continue;
    addRecord(record);
    changed.push(record);
  }
  if (changed.length === 0) return;
  for (const fn of changedListeners) fn(changed);
}
