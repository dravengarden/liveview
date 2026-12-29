import { needsSignIn } from "../session.domain.ts";
import { sessionState } from "../session.ts";
import { onSessionToken } from "../session-token.ts";
import { readAgg } from "./agg.ts";
import { pwaDownloadsEnabled, pwaNetworkAvailable, pwaOfflineAvailable } from "../pwa.ts";
import { downloadLimits } from "../retry-limits.ts";
import { serverGate } from "../server-gate.ts";
import { cancelAdoption, scheduleAdoption } from "./adopt.ts";
import { deleteBlob, getBlobRecord, hasBlob } from "./blobs.ts";
import { fetchBody } from "./fetch-body.ts";
import { bodyKnownPresent, noteBodyPresent, seedKnownBodies } from "./known-bodies.ts";
import { forEachCursor, withTxn } from "./idb.ts";
import {
  enqueueCacheDelete,
  enqueueCacheFromUrl,
  isCacheQueued,
  nativeAudioCacheAvailable,
} from "./media-bridge.ts";
import { replicaIsOffline } from "./offline-probe.ts";
import { allPathRecords, pathRecordForHash, pathRecords } from "./path-index.ts";
import {
  currentReplicaPolicy,
  persistBodyForKind,
  replicaUsable,
} from "./policy.ts";
import {
  forgetFullDevice,
  makeRoom,
  noteStored,
  storeBody,
  waitForRoomMs,
} from "./storage.ts";
import { listedVersion } from "./update.domain.ts";
import {
  getWorklist,
  mutateWorklistUnlocked,
  removeFetch,
  removeFetches,
  withWorklistLock,
} from "./worklist.ts";
import {
  AGG_AUDIO,
  type BlobRecord,
  INDEX_BY_KIND,
  isAudioKind,
  STORE_BLOBS,
} from "./schema.domain.ts";
import {
  joinRemoteUrl,
  type ReplicaWorkerFill,
  type ReplicaWorkerFillItem,
  type ReplicaWorkerOut,
  runWithTimeBudget,
  replicaWorkerSessionMessage,
  spawnReplicaWorker,
} from "./worker.ts";

let remoteBase = "";
let origins: string[] = [];
let worker: Worker | null = null;
let workerFailed = false;

export function setReplicaRemote(
  base: string,
  remoteOrigins: readonly string[] = [],
): void {
  remoteBase = base;
  origins = [...remoteOrigins];
}

onSessionToken(() => {
  worker?.postMessage(replicaWorkerSessionMessage());
  refusedAt = undefined;
  schedulePull(0);
});

/** A browser signs in with a cookie, of which no token tells. */
sessionState.subscribe(() => {
  if (refusedAt === undefined || needsSignIn(sessionState.get())) return;
  refusedAt = undefined;
  schedulePull(0);
});

export function replicaRemoteBase(): string {
  return remoteBase;
}

export function absoluteReplicaUrl(pathOrUrl: string): string {
  return joinRemoteUrl(remoteBase, pathOrUrl);
}

// ── Eager text/art fill bookkeeping ────────────────────────────────────────
// A batch already handed to the worker must not be posted again, and neither a
// body that keeps failing nor a server that does may be hammered.

/** Hash → time it was handed to the worker. */
const inFlight = new Map<string, number>();
/** A worker message that never arrives must not wedge the pump forever. */
export const IN_FLIGHT_STALE_MS = 120_000;
/** Hashes posted by replayWorklist; only those live on the persisted worklist. */
const replayPosted = new Set<string>();
let pullRunning: Promise<void> | null = null;
let pullTimer: ReturnType<typeof setTimeout> | undefined;
/** When the server last refused a batch for want of a session. */
let refusedAt: number | undefined;
/** A page that knows nothing of a missing session asks again after this long: a
 *  sign-in in another tab changes the cookie without a word. */
const SESSION_RETRY_MS = 60_000;

function signInNeeded(now: number): boolean {
  if (refusedAt === undefined) return false;
  return needsSignIn(sessionState.get()) || now - refusedAt < SESSION_RETRY_MS;
}

/** Fill again later: a failed body's wait is over, the server may be back, or a
 *  batch left work behind. The earliest wish wins. */
let pullDueAt = Infinity;
function schedulePull(delayMs: number): void {
  if (currentReplicaPolicy().mode !== "eager") return;
  const dueAt = Date.now() + delayMs;
  if (dueAt >= pullDueAt) return;
  clearTimeout(pullTimer);
  pullDueAt = dueAt;
  pullTimer = setTimeout(() => {
    pullDueAt = Infinity;
    void pullMissingTextArt().catch((error: unknown) => {
      console.warn("replica: fill failed", error);
    });
  }, delayMs);
}

/** An item of the batch is settled. After the last one, take over what is now
 *  complete and look for what is left. */
function settle(hash: string): void {
  if (!inFlight.delete(hash)) return;
  scheduleAdoption();
  if (inFlight.size === 0) schedulePull(0);
}

function pruneStaleInFlight(now: number): void {
  for (const [hash, started] of inFlight) {
    if (now - started > IN_FLIGHT_STALE_MS) inFlight.delete(hash);
  }
}

/** Test seam: forget fill bookkeeping between cases. */
export function resetFillState(): void {
  inFlight.clear();
  replayPosted.clear();
  pullRunning = null;
  clearTimeout(pullTimer);
  pullDueAt = Infinity;
  refusedAt = undefined;
  cancelAdoption();
}

export function fillInFlightCount(): number {
  return inFlight.size;
}

function browserDownloadsPaused(): boolean {
  return pwaOfflineAvailable() && (!pwaDownloadsEnabled() || !pwaNetworkAvailable());
}

/** Stop the queued background fill without changing stored content or worklist. */
export function pauseReplicaFill(): void {
  worker?.terminate();
  worker = null;
  inFlight.clear();
  replayPosted.clear();
  clearTimeout(pullTimer);
  pullDueAt = Infinity;
}

async function fillOne(item: ReplicaWorkerFillItem): Promise<void> {
  if (browserDownloadsPaused() || signInNeeded(Date.now())) return;
  const url = joinRemoteUrl(remoteBase, item.url);
  if (isAudioKind(item.kind)) {
    if (await hasBlob(item.hash)) return;
    enqueueCacheFromUrl(item.hash, url, item.bytes);
    return;
  }
  if (!persistBodyForKind(item.kind) || waitForRoomMs(Date.now()) > 0) return;
  if (await hasBlob(item.hash)) return;
  const answer = await fetchBody(item, url);
  switch (answer.kind) {
    case "body":
      if (
        await storeBody({
          hash: item.hash,
          kind: item.kind,
          bytes: item.bytes || answer.data.byteLength,
          pinned: 0,
          mtime: Date.now(),
          present: 1,
          data: answer.data,
        })
      ) downloadLimits.succeeded(item.hash);
      return;
    case "refused":
    case "unanswered":
      downloadLimits.failed(item.hash, answer.kind, Date.now());
      return;
    case "sign-in":
      refusedAt = Date.now();
      return;
    case "resting":
      return;
  }
}

async function fillOnMainThread(items: ReplicaWorkerFillItem[]): Promise<void> {
  await runWithTimeBudget(items, async (item) => {
    try {
      await fillOne(item);
    } catch (error) {
      // One bad item must not abort the rest of the batch.
      console.warn("replica: storing a body failed", error);
    }
  });
}

async function hashesDone(
  items: ReplicaWorkerFillItem[],
): Promise<string[]> {
  const done: string[] = [];
  for (const item of items) {
    if (isAudioKind(item.kind) || !persistBodyForKind(item.kind)) {
      done.push(item.hash);
      continue;
    }
    if (await hasBlob(item.hash)) done.push(item.hash);
  }
  return done;
}

async function fillOnMainThreadAndDrain(
  items: ReplicaWorkerFillItem[],
): Promise<void> {
  try {
    await fillOnMainThread(items);
    await removeFetches(await hashesDone(items));
  } finally {
    for (const item of items) {
      replayPosted.delete(item.hash);
      settle(item.hash);
    }
  }
}

async function dropFromWorklist(hash: string): Promise<void> {
  if (replayPosted.delete(hash)) await removeFetch(hash);
}

async function onWorkerMessage(msg: ReplicaWorkerOut): Promise<void> {
  if (browserDownloadsPaused()) return;
  switch (msg.type) {
    case "ready":
      return;
    case "media":
      enqueueCacheFromUrl(msg.hash, msg.url, msg.bytes);
      await dropFromWorklist(msg.hash);
      return;
    case "filled":
      serverGate.answered();
      downloadLimits.succeeded(msg.hash);
      noteBodyPresent(msg.hash);
      noteStored(Date.now());
      settle(msg.hash);
      await dropFromWorklist(msg.hash);
      return;
    case "failed":
      if (msg.failure === "refused") serverGate.answered();
      else serverGate.failed(Date.now(), msg.retryAfterMs);
      downloadLimits.failed(msg.hash, msg.failure, Date.now());
      settle(msg.hash);
      return;
    case "full":
      try {
        await makeRoom(msg.kind, Date.now());
      } finally {
        settle(msg.hash);
      }
      return;
    case "skipped":
      if (msg.signIn) refusedAt = Date.now();
      settle(msg.hash);
      return;
    case "fallback":
      workerFailed = true;
      worker?.terminate();
      worker = null;
      await fillOnMainThreadAndDrain(msg.items);
  }
}

function ensureWorker(): Worker | null {
  if (workerFailed) return null;
  if (worker) return worker;
  worker = spawnReplicaWorker({ remoteBase, origins });
  if (!worker) {
    workerFailed = true;
    return null;
  }
  worker.addEventListener("message", (event: MessageEvent<ReplicaWorkerOut>) => {
    void onWorkerMessage(event.data).catch((error: unknown) => {
      console.warn("replica: worker message handling failed", error);
    });
  });
  worker.addEventListener("error", () => {
    workerFailed = true;
    worker = null;
    // Nothing will report on the posted batch; let the next pull re-plan it.
    inFlight.clear();
  });
  return worker;
}

function fillMessage(items: ReplicaWorkerFillItem[]): ReplicaWorkerFill {
  return {
    type: "fill",
    items,
    persistFullSizeArtwork: currentReplicaPolicy().persistFullSizeArtwork,
  };
}

/**
 * Replica paths (`<slug>/<rendition>/<lang>/<rel>`) of text chapters whose body
 * is stored, so offline navigation can tell readable chapters apart. `null`
 * when the replica cannot answer (disabled, or a layout without the index).
 */
export async function storedTextPaths(): Promise<Set<string> | null> {
  if (!replicaUsable()) return null;
  try {
    if (!(await seedKnownBodies())) return null;
  } catch {
    return null;
  }
  const out = new Set<string>();
  for (const rec of allPathRecords()) {
    if (rec.kind !== "text") continue;
    if (bodyKnownPresent(rec.hash) || (rec.next && bodyKnownPresent(rec.next.hash))) out.add(rec.path);
  }
  return out;
}

/** What a reader needs first: the way into a book, its card, its text. */
const FILL_ORDER = ["list", "card-backdrop", "text", "spoken", "units"];
function fillRank(kind: string): number {
  const at = FILL_ORDER.indexOf(kind);
  return at < 0 ? FILL_ORDER.length : at;
}

/** Listed bodies that are not stored, in the order to fetch them. */
export async function missingTextArt(): Promise<ReplicaWorkerFillItem[]> {
  const out: ReplicaWorkerFillItem[] = [];
  const seen = new Set<string>();
  await seedKnownBodies();
  for (const rec of allPathRecords()) {
    if (rec.unlisted) continue;
    const { hash, kind, url, bytes } = listedVersion(rec);
    if (isAudioKind(kind) || seen.has(hash)) continue;
    if (!persistBodyForKind(kind)) continue;
    seen.add(hash);
    // Skip the body read for hashes already confirmed local this session.
    if (bodyKnownPresent(hash)) continue;
    const row = await getBlobRecord(hash);
    if (row?.present === 1 && row.data) {
      noteBodyPresent(hash);
      continue;
    }
    out.push({ hash, url, kind, bytes });
  }
  return out.sort((a, b) => fillRank(a.kind) - fillRank(b.kind));
}

async function presentAudioHashes(): Promise<Set<string>> {
  return withTxn([STORE_BLOBS], "readonly", async (txn) => {
    const present = new Set<string>();
    const index = txn.objectStore(STORE_BLOBS).index(INDEX_BY_KIND);
    await forEachCursor<BlobRecord>(
      index,
      IDBKeyRange.only("audio"),
      (value) => {
        if (value.present === 1) present.add(value.hash);
      },
    );
    return present;
  });
}

/** Bound automatic fill to remaining cap (pinned + LRU headroom). One worklist
 *  mutation; cacheFromUrl posts are constant-size and natively 6-wide. */
export async function enqueueMissingAudio(): Promise<void> {
  if (!replicaUsable()) return;
  const cap = currentReplicaPolicy().capBytes;
  const audio = await readAgg(AGG_AUDIO);
  const present = await presentAudioHashes();
  const pending = (await getWorklist()).fetch;
  const queued = new Set(pending.map((item) => item.hash));
  const retry: { hash: string; url: string; bytes: number }[] = [];
  let reserved = audio.cachedBytes;
  for (const hash of queued) {
    if (present.has(hash)) continue;
    const rec = pathRecordForHash(hash);
    const size = rec && rec.bytes > 0 ? rec.bytes : 1;
    if (!pwaOfflineAvailable() || isCacheQueued(hash)) reserved += size;
    else if (rec && isAudioKind(rec.kind) && reserved + size <= cap) {
      reserved += size;
      retry.push({ hash, url: joinRemoteUrl(remoteBase, rec.url), bytes: size });
    }
  }
  let remaining = Math.max(0, cap - reserved);
  const missing: { hash: string; url: string; bytes: number }[] = [];
  const seen = new Set<string>();
  for (const { unlisted, ...path } of allPathRecords()) {
    const rec = listedVersion(path);
    if (unlisted || !isAudioKind(rec.kind) || seen.has(rec.hash)) continue;
    seen.add(rec.hash);
    if (
      present.has(rec.hash) || queued.has(rec.hash) || isCacheQueued(rec.hash)
    ) {
      continue;
    }
    const size = rec.bytes > 0 ? rec.bytes : 1;
    if (remaining < size) continue;
    remaining -= size;
    missing.push({
      hash: rec.hash,
      url: joinRemoteUrl(remoteBase, rec.url),
      bytes: size,
    });
  }
  if (missing.length > 0) await withWorklistLock(async () => {
    await mutateWorklistUnlocked((wl) => {
      const have = new Set(wl.fetch.map((item) => item.hash));
      for (const item of missing) {
        if (!have.has(item.hash)) {
          wl.fetch.push({ hash: item.hash, url: item.url });
        }
      }
    });
  });
  await runWithTimeBudget([...retry, ...missing], async (item) => {
    enqueueCacheFromUrl(item.hash, item.url, item.bytes);
  });
}

/**
 * Eager text/art fill. Single-flight, and while a posted batch is still being
 * filled the call is a no-op: the end of the batch looks for more work itself.
 * Bodies that failed, a server that rests and a full device each have to wait.
 */
export function pullMissingTextArt(): Promise<void> {
  pullRunning ??= runPull().finally(() => {
    pullRunning = null;
  });
  return pullRunning;
}

/** The reader asked for the downloads again: nothing has to wait any longer. */
export function retryFill(): void {
  downloadLimits.clear();
  serverGate.expectAnswer(Date.now());
  refusedAt = undefined;
  forgetFullDevice();
  schedulePull(0);
}

async function runPull(): Promise<void> {
  if (!replicaUsable() || browserDownloadsPaused() || replicaIsOffline()) return;
  if (pathRecords().size === 0) return;
  const now = Date.now();
  if (signInNeeded(now)) {
    if (!needsSignIn(sessionState.get())) schedulePull(SESSION_RETRY_MS);
    return;
  }
  pruneStaleInFlight(now);
  if (inFlight.size > 0) return;
  if (waitForRoomMs(now) > 0) {
    schedulePull(waitForRoomMs(now));
    return;
  }
  const missing = await missingTextArt();
  // Bodies may have arrived in another tab, or before the app was closed.
  scheduleAdoption();
  const items = missing.filter((item) => downloadLimits.mayTry(item.hash, now));
  if (browserDownloadsPaused()) return;
  if (items.length === 0) {
    const next = Math.min(...missing.map((item) => downloadLimits.retryAt(item.hash) ?? Infinity));
    if (Number.isFinite(next)) schedulePull(Math.max(next - now, 1_000));
    return;
  }
  const w = ensureWorker();
  let batch = items;
  if (serverGate.resting(now)) {
    // The gate does not see the worker's requests, so the batch asks for them.
    if (serverGate.nextAt(now) > now || (w && !serverGate.admit(now))) {
      schedulePull(Math.max(serverGate.nextAt(now) - now, 1_000));
      return;
    }
    // A resting server gets a single request.
    batch = items.slice(0, 1);
  }
  for (const item of batch) inFlight.set(item.hash, now);
  if (w) w.postMessage(fillMessage(batch));
  else await fillOnMainThreadAndDrain(batch);
}

export async function replayWorklist(): Promise<void> {
  await withWorklistLock(async () => {
    const wl = await getWorklist();
    const keepEvict: string[] = [];
    const nativeStore = nativeAudioCacheAvailable();
    for (const hash of wl.evict) {
      // Listed again since: the file is wanted after all.
      if (pathRecordForHash(hash)) continue;
      const existed = await getBlobRecord(hash);
      await deleteBlob(hash);
      const posted = enqueueCacheDelete(hash);
      if (posted) continue;
      if (existed && !isAudioKind(existed.kind)) continue;
      // Without a native store (PWA) there is nothing to delete; retaining the
      // hash would grow the worklist forever.
      if (!nativeStore) continue;
      keepEvict.push(hash);
    }
    const pending = wl.fetch;
    await mutateWorklistUnlocked((next) => {
      next.evict = keepEvict;
      next.fetch = pending;
    });
    if (pending.length === 0 || browserDownloadsPaused()) return;
    const items: ReplicaWorkerFillItem[] = [];
    for (const item of pending) {
      const rec = pathRecordForHash(item.hash);
      // Audio resumes through the book scheduler, which rechecks the selected
      // voice, network policy, priority, and storage budget before dispatch.
      if (rec && isAudioKind(rec.kind)) continue;
      items.push({
        hash: item.hash,
        url: item.url,
        kind: rec?.kind ?? "text",
        bytes: rec?.bytes ?? 0,
      });
    }
    const w = ensureWorker();
    if (w) {
      for (const item of items) replayPosted.add(item.hash);
      w.postMessage(fillMessage(items));
      return;
    }
    const policy = currentReplicaPolicy();
    if (policy.mode === "lazy") return;
    await fillOnMainThread(items);
    const done = new Set(await hashesDone(items));
    await mutateWorklistUnlocked((next) => {
      next.fetch = next.fetch.filter((item) => !done.has(item.hash));
    });
  });
}
