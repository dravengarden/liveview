import { ingestDag } from "../audioMediaIndex.ts";
import { contentReplicaStats } from "./agg.ts";
import { pwaNetworkAvailable } from "../pwa.ts";
import { downloadLimits } from "../retry-limits.ts";
import { serverGate } from "../server-gate.ts";
import { noteLibraryAnswered, scheduleAdoption } from "./adopt.ts";
import { getBlob, getBlobRecord, noteBlobAccess } from "./blobs.ts";
import { isAnswerTo, isBodyOf, isJsonBody, opensAsJson } from "./body-check.ts";
import { imageRecords, listedFiles, storedImages } from "./chapter-images.domain.ts";
import { idbRequest, withTxn } from "./idb.ts";
import { bodyKnownPresent } from "./known-bodies.ts";
import { answered, LocalSilence } from "./local-answer.ts";
import { applyDag, parseManifest, parseRoot } from "./manifest.ts";
import { replicaIsOffline, setReplicaOfflineProbe } from "./offline-probe.ts";
import {
  allPathRecords,
  indexedRoot,
  normalizeReplicaUrl,
  onPathIndexAdopted,
  onPathsUpdated,
  pathRecord,
  pathRecordByUrl,
  pathRecordForHash,
  pathRecords,
} from "./path-index.ts";
import { readRoot } from "./path-store.ts";
import { currentReplicaPolicy, persistBodyForKind, replicaUsable } from "./policy.ts";
import { rereadRecord } from "./reread.ts";
import { storeBody } from "./storage.ts";
import { groupPaths, listedVersion } from "./update.domain.ts";
import {
  type BlobRecord,
  isArtworkKind,
  isAudioKind,
  META_URL_PREFIX,
  type MetaRecord,
  type PathRecord,
  REPLICA_DAG_MS,
  REPLICA_FETCH_MS,
  REPLICA_FRESH_GRACE_MS,
  REPLICA_UNREACHABLE_FETCH_MS,
  STORE_META,
  UNREADABLE_HEADER,
} from "./schema.domain.ts";
import { replicaRemoteBase } from "./sync.ts";
import {
  noteServerResponse,
  noteServerUnreachable,
  noteStaleRead,
  serverReachability,
} from "../serverReachability.ts";
import { joinRemoteUrl } from "./worker-messages.ts";

export interface ReplicaContentFetchOpts {
  cacheFirst?: boolean;
  /** Prefer what the server publishes now to an older stored version, when it
   *  answers in time. For readers that already show the stored version. */
  fresh?: boolean;
  /** Skip network entirely (net === "none" / known offline). */
  offline?: boolean;
  /** Override the overall fetch budget. Instant 0 when offline. */
  connectMs?: number;
  /** Override how long one attempt to read the stored copy may take. */
  localMs?: number;
  /** The server's answer to a read that was served from the local copy because
   *  the grace had passed. Not called when the request fails. */
  onLate?: (response: Response) => void;
}

export interface ReplicaAudioResource {
  hash: string;
  kind: "audio" | "marks";
  url: string;
  path: string;
  bytes: number;
}

export { replicaIsOffline, setReplicaOfflineProbe };

/** 0 when net is none; otherwise a body-inclusive budget (not connect-only).
 *  While the server is known unreachable the budget is short: the request still
 *  probes for recovery, but a missing resource reports "not downloaded" quickly
 *  instead of after the full timeout. */
export function replicaFetchBudgetMs(opts?: ReplicaContentFetchOpts): number {
  if (opts?.offline === true || replicaIsOffline()) return 0;
  if (opts?.connectMs !== undefined) return opts.connectMs;
  return serverReachability() === "unreachable"
    ? REPLICA_UNREACHABLE_FETCH_MS
    : REPLICA_FETCH_MS;
}

/** Marks a response answered from the local copy because the server did not
 *  answer in time. Callers that memoize a read can refetch it later. */
export const STALE_HEADER = "x-lv-stale";

function unreadable504(): Response {
  return new Response(null, { status: 504, statusText: "unreadable", headers: { [UNREADABLE_HEADER]: "1" } });
}

/** The answer of the device's storage, or null when it gives none. */
async function localAnswer<T>(read: () => Promise<T>, opts?: ReplicaContentFetchOpts): Promise<{ readonly value: T } | null> {
  try {
    return { value: await answered(read, opts?.localMs) };
  } catch (error) {
    if (error instanceof LocalSilence) return null;
    throw error;
  }
}

function staleResponse(body: ArrayBuffer): Response {
  noteStaleRead();
  return new Response(body, { status: 200, headers: { [STALE_HEADER]: "1" } });
}

function offline504(): Response {
  return new Response(null, { status: 504, statusText: "offline" });
}

function urlCacheKey(norm: string): string {
  return `${META_URL_PREFIX}${norm}`;
}

async function getUrlCache(norm: string): Promise<ArrayBuffer | undefined> {
  if (!replicaUsable()) return undefined;
  try {
    return await withTxn([STORE_META], "readonly", async (txn) => {
      const rec = await idbRequest(
        txn.objectStore(STORE_META).get(urlCacheKey(norm)) as IDBRequest<
          MetaRecord | undefined
        >,
      );
      return rec?.value instanceof ArrayBuffer ? rec.value : undefined;
    });
  } catch {
    // IDB failure is a cache miss, never a rejected read.
    return undefined;
  }
}

async function putUrlCache(norm: string, data: ArrayBuffer): Promise<void> {
  if (!replicaUsable()) return;
  const rec: MetaRecord = { key: urlCacheKey(norm), value: data };
  await withTxn([STORE_META], "readwrite", async (txn) => {
    await idbRequest(txn.objectStore(STORE_META).put(rec));
  });
}

/** Persist an acknowledged user-metadata mutation for immediate offline reads. */
export async function cacheReplicaMetadata(
  url: string,
  value: unknown,
): Promise<void> {
  const bytes = new TextEncoder().encode(JSON.stringify(value));
  try {
    await putUrlCache(normalizeReplicaUrl(url), bytes.buffer);
  } catch {
    /* An acknowledged server mutation remains successful if the cache fails. */
  }
}

/** An answer with its whole body. */
interface Answer {
  readonly response: Response;
  readonly data: ArrayBuffer;
}

/** The body, chunk by chunk. A slow connection may take its time; `arrived` is
 *  told of each chunk, so that only a transfer that stands still is given up. */
async function readBody(response: Response, arrived: () => void): Promise<ArrayBuffer> {
  const chunks: Uint8Array<ArrayBuffer>[] = [];
  let size = 0;
  const reader = response.body?.getReader();
  for (let part = await reader?.read(); part && !part.done; part = await reader?.read()) {
    arrived();
    chunks.push(part.value);
    size += part.value.byteLength;
  }
  const body = new Uint8Array(size);
  let at = 0;
  for (const chunk of chunks) {
    body.set(chunk, at);
    at += chunk.byteLength;
  }
  return body.buffer;
}

/** Ask the server. Rejects when it does not begin to answer within the budget, or
 *  when its answer stands still for as long. */
async function fetchAbsolute(
  url: string,
  budgetMs: number,
  headers?: Record<string, string>,
): Promise<Answer> {
  if (budgetMs <= 0) throw new Error("offline");
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let giveUp = (): void => undefined;
  // Not every response stream listens to the signal of its request.
  const late = new Promise<never>((_resolve, reject) => {
    giveUp = () => {
      // Named, so that the server gate can tell it from a caller's change of mind.
      const reason = new DOMException("no answer in time", "TimeoutError");
      controller.abort(reason);
      reject(reason);
    };
  });
  const wait = (): void => {
    globalThis.clearTimeout(timer);
    timer = globalThis.setTimeout(giveUp, budgetMs);
  };
  const ask = async (): Promise<Answer> => {
    const response = await fetch(url, {
      cache: "no-store",
      signal: controller.signal,
      ...(headers ? { headers } : {}),
    });
    noteServerResponse(response);
    wait();
    return { response, data: await readBody(response, wait) };
  };
  wait();
  try {
    return await Promise.race([ask(), late]);
  } catch (error) {
    noteServerUnreachable();
    throw error;
  } finally {
    globalThis.clearTimeout(timer);
  }
}

/** The answer, or null once the time a reader waits for a fresher one is over. */
async function withinGrace<T>(network: Promise<T>): Promise<{ readonly answer: T } | null> {
  const grace = serverReachability() === "unreachable" ? 0 : REPLICA_FRESH_GRACE_MS;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const waited = await Promise.race([
    network.then((answer) => ({ answer })),
    new Promise<null>((resolve) => {
      timer = globalThis.setTimeout(() => resolve(null), grace);
    }),
  ]);
  globalThis.clearTimeout(timer);
  return waited;
}

/** Tell the caller what the server said after all. */
function reportLate(network: Promise<Response | undefined>, onLate: ReplicaContentFetchOpts["onLate"]): void {
  if (!onLate) return;
  void network.then((response) => {
    if (response?.ok) onLate(response);
  });
}

function absoluteUrl(pathOrUrl: string): string {
  return joinRemoteUrl(replicaRemoteBase(), pathOrUrl);
}

type ArtworkEntry = { kind: string; slug: string; hash: string; url: string };
const artworkObjectUrls = new Map<string, ArtworkEntry>();

function artworkCacheKey(kind: string, slug: string): string {
  return `${kind}\0${slug}`;
}

export function slugFromArtworkUrl(url: string): string | undefined {
  const norm = normalizeReplicaUrl(url);
  const q = norm.indexOf("?");
  if (q < 0) return undefined;
  return new URLSearchParams(norm.slice(q + 1)).get("book") ?? undefined;
}

function artworkRecord(kind: string, slug: string): PathRecord | undefined {
  return pathRecordByUrl(`/api/${kind}?book=${slug}`) ??
    pathRecordByUrl(`/api/${kind}?book=${encodeURIComponent(slug)}`);
}

function revokeObjectUrl(url: string): void {
  try {
    URL.revokeObjectURL(url);
  } catch {
    // already revoked
  }
}

function forgetArtworkUrl(key: string): void {
  const prev = artworkObjectUrls.get(key);
  if (!prev) return;
  artworkObjectUrls.delete(key);
  revokeObjectUrl(prev.url);
}

function rememberArtworkUrl(
  kind: string,
  slug: string,
  hash: string,
  data: ArrayBuffer,
): string | undefined {
  if (typeof URL === "undefined" || typeof URL.createObjectURL !== "function") {
    return undefined;
  }
  const key = artworkCacheKey(kind, slug);
  const prev = artworkObjectUrls.get(key);
  if (prev) {
    // Same bytes: an <img> may already be showing this URL; revoking it would
    // blank that image. Only a changed hash replaces (and revokes) the URL.
    if (prev.hash === hash) return prev.url;
    artworkObjectUrls.delete(key);
    revokeObjectUrl(prev.url);
  }
  const url = URL.createObjectURL(new Blob([new Uint8Array(data)]));
  artworkObjectUrls.set(key, { kind, slug, hash, url });
  return url;
}

function noteArtwork(rec: PathRecord, data: ArrayBuffer): void {
  if (!isArtworkKind(rec.kind)) return;
  const slug = slugFromArtworkUrl(rec.url);
  if (!slug) return;
  rememberArtworkUrl(rec.kind, slug, rec.hash, data);
}

export function pruneStaleArtworkObjectUrls(): void {
  for (const [key, entry] of artworkObjectUrls) {
    const rec = artworkRecord(entry.kind, entry.slug);
    if (rec && rec.hash === entry.hash) continue;
    forgetArtworkUrl(key);
  }
}

onPathIndexAdopted(pruneStaleArtworkObjectUrls);
onPathsUpdated(pruneStaleArtworkObjectUrls);

export function artworkBlobSrc(
  kind: string,
  slug: string,
): string | undefined {
  const key = artworkCacheKey(kind, slug);
  const cached = artworkObjectUrls.get(key);
  if (!cached) return undefined;
  const rec = artworkRecord(kind, slug);
  if (!rec || rec.hash !== cached.hash) {
    forgetArtworkUrl(key);
    return undefined;
  }
  return cached.url;
}

export function resetArtworkObjectUrls(): void {
  for (const entry of artworkObjectUrls.values()) {
    revokeObjectUrl(entry.url);
  }
  artworkObjectUrls.clear();
  artworkLoads.clear();
}

/** One IDB read per (kind, slug, hash) at a time; concurrent callers share it. */
const artworkLoads = new Map<string, Promise<string | undefined>>();

/** IDB-backed blob: URL when the artwork body is local. */
export function materializeArtworkSrc(
  kind: string,
  slug: string,
): Promise<string | undefined> {
  const rec = artworkRecord(kind, slug);
  if (!rec) {
    forgetArtworkUrl(artworkCacheKey(kind, slug));
    return Promise.resolve(undefined);
  }
  const cached = artworkBlobSrc(kind, slug);
  if (cached) return Promise.resolve(cached);
  if (!replicaUsable()) return Promise.resolve(undefined);
  const loadKey = `${artworkCacheKey(kind, slug)}\0${rec.hash}`;
  const inFlight = artworkLoads.get(loadKey);
  if (inFlight) return inFlight;
  const load = (async (): Promise<string | undefined> => {
    try {
      const data = await getBlob(rec.hash);
      if (!data) return undefined;
      return rememberArtworkUrl(kind, slug, rec.hash, data);
    } catch {
      return undefined;
    } finally {
      artworkLoads.delete(loadKey);
    }
  })();
  artworkLoads.set(loadKey, load);
  return load;
}

async function localRecord(hash: string): Promise<BlobRecord | undefined> {
  try {
    return await getBlobRecord(hash);
  } catch {
    // IDB failure degrades to the network path instead of rejecting a read.
    return undefined;
  }
}

/** The stored body of a record: the version it serves, or else the one that
 *  replaces it. */
async function storedBody(rec: PathRecord): Promise<ArrayBuffer | undefined> {
  for (const version of rec.next ? [rec, rec.next] : [rec]) {
    const row = await localRecord(version.hash);
    if (!row?.data) continue;
    noteBlobAccess(row);
    noteArtwork({ path: rec.path, ...version }, row.data);
    return row.data;
  }
  return undefined;
}

/** Keep a body that came over the network, once it is known to be the right
 *  one. Runs after the reader has it. */
async function keepBody(rec: PathRecord, data: ArrayBuffer): Promise<void> {
  if (isAudioKind(rec.kind) || !isBodyOf(rec, data)) return;
  if (persistBodyForKind(rec.kind)) {
    const stored = await storeBody({
      hash: rec.hash,
      kind: rec.kind,
      bytes: rec.bytes || data.byteLength,
      pinned: 0,
      mtime: Date.now(),
      present: 1,
      data,
    });
    if (stored) scheduleAdoption();
  }
  noteArtwork(rec, data);
}

const keeping = new Set<Promise<void>>();
function keepLater(rec: PathRecord, data: ArrayBuffer): void {
  const kept = new Promise<void>((resolve) => {
    setTimeout(resolve, 0);
  }).then(() => keepBody(rec, data)).catch((error: unknown) => {
    // Quota / IDB must not turn a 200 into "offline".
    console.warn("replica: a read body was not stored", error);
  });
  keeping.add(kept);
  void kept.then(() => keeping.delete(kept));
}

/** Resolves once every body that a read brought is stored or dropped. */
export async function keptReads(): Promise<void> {
  await Promise.all(keeping);
}

/** Ask the server for one version. A usable body is kept for next time; a 4xx is
 *  its answer; anything else is `undefined`. */
async function fetchVersion(rec: PathRecord, budget: number): Promise<Response | undefined> {
  if (budget <= 0) return undefined;
  try {
    const { response, data } = await fetchAbsolute(absoluteUrl(rec.url), budget);
    // Preserve real client errors so the reader can distinguish a missing path
    // from a transient/offline miss.
    if (!response.ok) {
      return response.status >= 400 && response.status < 500
        ? new Response(data, { status: response.status, headers: response.headers })
        : undefined;
    }
    // A sign-in page or a portal is not the chapter, and an error document is no
    // list. Whether a chapter is whole is checked behind the reader's back.
    if (rec.kind === "list" ? !isBodyOf(rec, data) : isJsonBody(rec.kind) && !opensAsJson(data)) {
      return undefined;
    }
    // The audio preloader checks durable timing before starting the
    // native sound download. Text reads may still return immediately.
    if (rec.kind === "bundle") {
      if (!isBodyOf(rec, data)) return undefined;
      await keepBody(rec, data).catch(() => undefined);
    } else keepLater(rec, data);
    return new Response(data, { status: 200 });
  } catch {
    return undefined;
  }
}

/** Fetch the rest of an update whose old version was just read. A device that
 *  downloads the library does so anyway. */
async function fetchUpdate(rec: PathRecord): Promise<void> {
  if (currentReplicaPolicy().mode === "eager") return;
  for (const path of groupPaths(rec)) await fetchListed(path);
  const page = pathRecord(`${groupPaths(rec)[0]}#document`);
  if (page) await fetchChapterFiles((listedVersion(page).dependencies ?? []).map(hash => `@document/${hash}`));
  const text = pathRecord(rec.path);
  if (text?.kind !== "text" || !text.next) return;
  // The new text is taken over with the images it names. It may have come just
  // now, and is stored a moment after it came.
  await keptReads();
  const data = (await localRecord(text.next.hash))?.data;
  if (!data) return;
  const files = listedFiles(pathRecords());
  for (const image of storedImages(text.path, data)) {
    for (const { path } of imageRecords(files, text.path, image)) await fetchListed(path);
  }
}

/** Keep a refused or stalled picture out of the path to readable text. */
export async function fetchChapterFiles(paths: readonly string[]): Promise<void> {
  const pictures: string[] = [];
  const required: string[] = [];
  for (const path of paths) (pathRecord(path)?.kind === "asset" ? pictures : required).push(path);
  await Promise.all(required.map(fetchListed));
  for (const path of pictures) await fetchListed(path);
}

export async function fetchListed(path: string): Promise<void> {
  const known = pathRecord(path);
  if (!known || known.unlisted || !persistBodyForKind(known.kind)) return;
  const version = { path, ...listedVersion(known) };
  const now = Date.now();
  if (!downloadLimits.mayTry(version.hash, now) || replicaFetchBudgetMs() <= 0) return;
  if ((await localRecord(version.hash))?.data) return;
  const response = await fetchVersion(version, replicaFetchBudgetMs());
  if (response?.ok) downloadLimits.succeeded(version.hash);
  else downloadLimits.failed(version.hash, response ? "refused" : "unanswered", now);
}

/** The record with its stored body, as another tab may have left it. */
async function findStored(known: PathRecord): Promise<{ readonly rec: PathRecord; readonly body: ArrayBuffer | undefined }> {
  const body = await storedBody(known);
  if (body) return { rec: known, body };
  const reread = await rereadRecord(known);
  return reread ? { rec: reread, body: await storedBody(reread) } : { rec: known, body };
}

/** Read a listed resource. A stored version is the answer, without asking the
 *  server, even while a newer one is listed: the newer one is fetched behind it
 *  and read next time. */
async function resolveManifest(
  known: PathRecord,
  opts?: ReplicaContentFetchOpts,
): Promise<Response> {
  const local = await localAnswer(() => findStored(known), opts);
  const { rec, body } = local?.value ?? { rec: known, body: undefined };
  const listed: PathRecord = rec.next ? { path: rec.path, ...rec.next } : rec;
  if (body) {
    if (!rec.next || rec.unlisted) return new Response(body, { status: 200 });
    if (opts?.fresh) {
      const newer = rec.next.hash;
      const next = (await localAnswer(() => localRecord(newer), opts))?.value;
      if (next?.data) return new Response(next.data, { status: 200 });
      const network = fetchVersion(listed, replicaFetchBudgetMs(opts));
      const waited = await withinGrace(network);
      if (waited?.answer?.ok) return waited.answer;
      if (waited === null) reportLate(network, opts.onLate);
      return new Response(body, { status: 200 });
    }
    void fetchUpdate(rec);
    return new Response(body, { status: 200 });
  }
  // The reader waits for this one, so it may find out whether the server is back.
  serverGate.expectAnswer(Date.now());
  return await fetchVersion(listed, replicaFetchBudgetMs(opts)) ?? (local ? offline504() : unreadable504());
}

/** Network read of a url-keyed resource. A 200 refreshes the local copy; a 4xx
 *  is a real answer the caller sees when there is no local copy; anything else
 *  (5xx, timeout, network error) is `undefined`. Never rejects. */
async function fetchKeyed(
  norm: string,
  budget: number,
): Promise<Response | undefined> {
  try {
    const { response, data } = await fetchAbsolute(absoluteUrl(norm), budget);
    if (response.ok) {
      if (!isAnswerTo(norm, data)) return undefined;
      try {
        await putUrlCache(norm, data);
      } catch {
        // Persist is best-effort; the caller still gets the fresh body.
      }
      return new Response(data, { status: 200 });
    }
    if (response.status >= 400 && response.status < 500) {
      return new Response(data, { status: response.status, headers: response.headers });
    }
  } catch {
    // offline / timeout: the caller falls back to the local copy
  }
  return undefined;
}

/** Url-keyed (user-state) reads: the local copy when asked for it, else the
 *  network — but never held hostage by it. With a local copy, the server gets a
 *  short grace window to deliver a fresher answer (none when it is known
 *  unreachable); after that the local copy is served and the request finishes
 *  in the background, refreshing the copy for the next read. */
async function resolveKeyed(
  norm: string,
  opts?: ReplicaContentFetchOpts,
): Promise<Response> {
  const copy = (): Promise<{ readonly value: ArrayBuffer | undefined } | null> => localAnswer(() => getUrlCache(norm), opts);
  if (opts?.cacheFirst === true) {
    const hit = (await copy())?.value;
    if (hit) return new Response(hit, { status: 200 });
  }
  // A stored library needs no metadata refresh in airplane mode. A live
  // socket overrides a false browser hint. Explicit content misses can
  // still try the origin, including a first visit without a local root.
  const defer = opts?.fresh && indexedRoot() && !pwaNetworkAvailable();
  const budget = defer ? 0 : replicaFetchBudgetMs(opts);
  if (budget <= 0) {
    const local = await copy();
    if (!local) return unreadable504();
    return local.value ? staleResponse(local.value) : offline504();
  }
  // A chapter that no manifest lists yet: the reader waits for it all the same.
  if (norm.startsWith("/api/file?")) serverGate.expectAnswer(Date.now());
  const network = fetchKeyed(norm, budget);
  const local = (await copy())?.value;
  if (!local) return (await network) ?? offline504();
  const waited = await withinGrace(network);
  if (waited?.answer?.ok) return waited.answer;
  // A 4xx with a local copy (e.g. a proxy rejecting during an outage) or no
  // timely answer: the last-known state is the better answer.
  if (waited === null) reportLate(network, opts?.onLate);
  return staleResponse(local);
}

/**
 * Unified read path: manifest resources are hash-addressed; everything else is
 * url-keyed (cache-first when `cf=1`, else network-first-then-cache).
 */
export async function replicaContentFetch(
  url: string,
  opts?: ReplicaContentFetchOpts,
): Promise<Response> {
  const norm = normalizeReplicaUrl(url);
  // Replica disabled (IndexedDB failed at boot): the path index is empty and
  // url-keyed cache reads are skipped, so this degrades to plain network reads.
  const rec = replicaUsable()
    ? pathRecordByUrl(norm) ?? blobRecord(norm)
    : undefined;
  if (rec && !rootlessList(rec)) return resolveManifest(rec, opts);
  return resolveKeyed(norm, opts);
}

/** A list resource is addressed by `<root>:<url>`. Servers without a deploy
 *  root (filesystem preview) once listed them as `:<url>`, a constant that
 *  would pin the first copy forever; read those url-keyed instead. */
function rootlessList(rec: PathRecord): boolean {
  return rec.kind === "list" && rec.hash.startsWith(":");
}

function blobRecord(norm: string): PathRecord | undefined {
  if (!norm.startsWith("/api/blob/")) return undefined;
  const hash = norm.slice("/api/blob/".length).split("?")[0] ?? "";
  return hash ? pathRecordForHash(hash) : undefined;
}

/** The audio and marks the server lists. */
export function replicaAudioIndex(): ReplicaAudioResource[] {
  const out: ReplicaAudioResource[] = [];
  for (const path of allPathRecords()) {
    const rec = { path: path.path, ...listedVersion(path) };
    if (path.unlisted || path.path.endsWith("#audio@recording") || (rec.kind !== "audio" && rec.kind !== "marks")) continue;
    out.push({
      hash: rec.hash,
      kind: rec.kind,
      url: rec.url,
      path: rec.path,
      bytes: rec.bytes,
    });
  }
  return out;
}

/** How much of the listed text and artwork is stored. What an update replaces is
 *  stored too, but is no part of the library any more. */
export async function replicaCacheStats(): Promise<{
  cached: number;
  total: number;
  cachedBytes: number;
  totalBytes: number;
}> {
  const stats = await contentReplicaStats();
  const listed = new Set<string>();
  const older = new Map<string, number>();
  for (const rec of allPathRecords()) {
    if (!rec.unlisted) listed.add(listedVersion(rec).hash);
    if ((rec.next || rec.unlisted) && !isAudioKind(rec.kind) && rec.kind !== "bundle") older.set(rec.hash, rec.bytes);
  }
  for (const [hash, bytes] of older) {
    if (listed.has(hash) || !bodyKnownPresent(hash)) continue;
    stats.cached -= 1;
    stats.cachedBytes -= bytes;
  }
  return stats;
}

/** The deploy root the replica last applied, or null when none (or when the
 *  replica is unavailable). Never throws. */
export async function replicaAppliedRoot(): Promise<string | null> {
  if (!replicaUsable()) return null;
  try {
    return await readRoot();
  } catch {
    return null;
  }
}

/** The server's current deploy root via a plain no-store fetch (never the
 *  url-keyed replica cache: a stale cached root would mask a deploy). Null when
 *  offline or on any failure. */
export async function fetchServerRoot(): Promise<string | null> {
  if (indexedRoot() && !pwaNetworkAvailable()) return null;
  const budget = replicaFetchBudgetMs();
  if (budget <= 0) return null;
  try {
    const { response, data } = await fetchAbsolute(absoluteUrl("/api/root?body=2"), budget);
    if (!response.ok) return null;
    const { root } = parseRoot(new TextDecoder().decode(data));
    noteLibraryAnswered();
    return root;
  } catch {
    return null;
  }
}

let manifestRefresh: Promise<string> | null = null;

/** `/api/dag` only when `/api/root` changed. Ingests audioMediaIndex on apply.
 *  Single-flight: startup, foreground, the root poll, and WS updates may all
 *  ask at once; they share one root probe and at most one DAG download. */
export function refreshReplicaManifest(): Promise<string> {
  manifestRefresh ??= runManifestRefresh().finally(() => {
    manifestRefresh = null;
  });
  return manifestRefresh;
}

async function runManifestRefresh(): Promise<string> {
  if (!replicaUsable()) return "";
  const current = (await replicaAppliedRoot()) ?? "";
  if (replicaIsOffline()) return current;
  const serverRoot = await fetchServerRoot();
  // Fall through to the DAG on first boot so a missing /api/root still heals.
  if (serverRoot === null && current) return current;
  if (current && serverRoot === current) return current;
  try {
    const { response, data } = await fetchAbsolute(
      absoluteUrl("/api/dag?body=2"),
      REPLICA_DAG_MS,
      // The server's DAG ETag is the quoted deploy root.
      current ? { "If-None-Match": `"${current}"` } : undefined,
    );
    if (!response.ok) return current;
    const manifest = parseManifest(new TextDecoder().decode(data));
    await applyDag(manifest);
    // What an earlier update brought may be all that this one needs.
    noteLibraryAnswered();
    ingestDag(manifest.resources);
    return manifest.root;
  } catch {
    return current;
  }
}
