// Move stored paths to the version the server lists, once that version is
// stored, and delete what they replaced.

import { applyCachedDelta } from "./agg.ts";
import { pwaNetworkAvailable } from "../pwa.ts";
import { downloadLimits } from "../retry-limits.ts";
import { serverGate } from "../server-gate.ts";
import { serverReachability } from "../serverReachability.ts";
import { audioInUse, noteAudioInUse } from "./audio-in-use.ts";
import { presentHashesIn } from "./blobs.ts";
import { storedImages } from "./chapter-images.domain.ts";
import { idbRequest, withTxn } from "./idb.ts";
import { forgetKnownBodies } from "./known-bodies.ts";
import { hydratePathIndex, readRootFrom, writeRoot } from "./manifest.ts";
import { nativeAudioCacheAvailable } from "./media-bridge.ts";
import { replicaIsOffline } from "./offline-probe.ts";
import {
  indexedRoot,
  pathRecord,
  pathRecords,
  updatePathIndex,
} from "./path-index.ts";
import { currentReplicaPolicy, replicaUsable } from "./policy.ts";
import {
  type BlobRecord,
  isAudioKind,
  STORE_AGG,
  STORE_BLOBS,
  STORE_META,
  STORE_PATHS,
} from "./schema.domain.ts";
import { applied, awaitsBodies, groupPaths, type PathChange, settle, textsInQuestion } from "./update.domain.ts";
import { postEvictions } from "./worklist-evictions.ts";
import { mutateWorklistInTxn, withWorklistLock } from "./worklist.ts";

/** Paths per transaction, so a large update does not lock out chapter reads. */
const BATCH = 60;

function updatePending(): boolean {
  for (const rec of pathRecords().values()) if (rec.next || rec.unlisted) return true;
  return false;
}

/** The recording the player has open. Its file stays until another is played. */
export function setAudioInUse(hash: string | undefined): void {
  if (noteAudioInUse(hash)) scheduleAdoption();
}

/** Whole groups from the front of `changes`, at least one. */
function firstBatch(changes: readonly PathChange[]): readonly PathChange[] {
  let end = Math.min(BATCH, changes.length);
  const group = (change: PathChange | undefined): string | undefined =>
    change?.record && groupPaths(change.record)[0];
  while (end < changes.length && group(changes[end]) !== undefined && group(changes[end]) === group(changes[end - 1])) {
    end += 1;
  }
  return changes.slice(0, end);
}

/** Chapters with the same words in other places name other files. */
const textKey = (path: string, hash: string): string => `${path}\0${hash}`;

/** The images that stored chapter texts name, by {@link textKey}. */
let imagesOf: ReadonlyMap<string, readonly string[]> = new Map();

/** Read what the chapters of the update name. Not in the transaction that adopts:
 *  that one would keep readers waiting for as long as all the texts take. */
async function readImages(): Promise<void> {
  const texts = textsInQuestion(pathRecords());
  if (texts.length === 0) return;
  const known = imagesOf;
  const images = new Map<string, readonly string[]>();
  await withTxn([STORE_BLOBS], "readonly", async (txn) => {
    const blobs = txn.objectStore(STORE_BLOBS);
    const present = await presentHashesIn(blobs);
    for (const { path, hash } of texts) {
      const key = textKey(path, hash);
      const before = known.get(key);
      if (before) images.set(key, before);
      if (before || !present.has(hash)) continue;
      const row = await idbRequest(blobs.get(hash) as IDBRequest<BlobRecord | undefined>);
      if (row?.data) images.set(key, storedImages(path, row.data));
    }
  });
  imagesOf = images;
}

/** Whether the library server itself answered since the app started. */
let libraryAnswered = false;

/** The server said what it publishes. What waited only for a sign of life from it
 *  may go on. */
export function noteLibraryAnswered(): void {
  libraryAnswered = true;
  scheduleAdoption();
}

/** A failure only counts against a body while the server is there: a device
 *  without a network must keep the chapter that is complete. In a browser the
 *  replica's offline probe never tells, and at the start nobody does. */
function givenUp(hash: string): boolean {
  const now = Date.now();
  return libraryAnswered && serverReachability() === "reachable" &&
    !replicaIsOffline() && pwaNetworkAvailable() && !serverGate.resting(now) && downloadLimits.hopeless(hash, now);
}

type Step = "stale" | "done" | "more";

async function adoptBatch(): Promise<Step> {
  const complete = currentReplicaPolicy().mode === "eager";
  const queueEvictions = nativeAudioCacheAvailable();
  const root = indexedRoot();
  const outcome = await withTxn(
    [STORE_BLOBS, STORE_PATHS, STORE_AGG, STORE_META],
    "readwrite",
    async (txn) => {
      const blobs = txn.objectStore(STORE_BLOBS);
      const paths = txn.objectStore(STORE_PATHS);
      const meta = txn.objectStore(STORE_META);
      // Another tab applied a newer manifest: its records are the truth.
      if (await readRootFrom(meta) !== root) return null;
      const present = await presentHashesIn(blobs);
      const changes = settle(pathRecords(), (hash) => present.has(hash), {
        complete,
        images: (path, hash) => imagesOf.get(textKey(path, hash)),
        givenUp,
        inUse: audioInUse(),
      }).changes;
      const batch = firstBatch(changes);
      const released = new Map<string, number>();
      for (const { path, record } of batch) {
        const old = pathRecord(path);
        if (record) void paths.put(record);
        else void paths.delete(path);
        if (old && old.hash !== record?.hash) released.set(old.hash, (released.get(old.hash) ?? 0) + 1);
      }
      const after = applied(pathRecords(), batch);
      const stillNamed = new Set<string>();
      if (released.size > 0) {
        for (const rec of after.values()) {
          if (released.has(rec.hash)) stillNamed.add(rec.hash);
          if (rec.next && released.has(rec.next.hash)) stillNamed.add(rec.next.hash);
        }
      }
      const audio: string[] = [];
      const bodies: string[] = [];
      for (const hash of released.keys()) {
        if (stillNamed.has(hash)) continue;
        const row = await idbRequest(blobs.get(hash) as IDBRequest<BlobRecord | undefined>);
        if (!row) continue;
        void blobs.delete(hash);
        await applyCachedDelta(txn, row, undefined);
        (isAudioKind(row.kind) ? audio : bodies).push(hash);
      }
      const evictions = queueEvictions ? audio : [];
      if (audio.length > 0) {
        await mutateWorklistInTxn(txn, (wl) => {
          wl.evict.push(...evictions.filter((hash) => !wl.evict.includes(hash)));
          wl.fetch = wl.fetch.filter((item) => !audio.includes(item.hash));
        });
      }
      if (batch.length > 0 && root !== null) await writeRoot(meta, root, awaitsBodies(after.values()));
      return { batch, bodies, evictions, more: batch.length < changes.length };
    },
  );
  if (!outcome) return "stale";
  forgetKnownBodies(outcome.bodies);
  updatePathIndex(outcome.batch);
  await postEvictions(outcome.evictions);
  return outcome.more ? "more" : "done";
}

/** Adopt every update that is stored completely. Another tab may have changed
 *  the library meanwhile; then the records are read again first. */
export async function adoptStoredUpdates(): Promise<void> {
  if (!replicaUsable()) return;
  let rereads = 0;
  while (updatePending()) {
    await readImages();
    const step = await withWorklistLock(adoptBatch);
    if (step === "done") return;
    if (step === "stale") {
      if (++rereads > 1) return;
      await hydratePathIndex();
    }
  }
}

const ADOPT_DELAY_MS = 1_000;
let timer: ReturnType<typeof setTimeout> | undefined;

/** Adopt soon. Bodies arrive in bursts, so a burst is one pass. */
export function scheduleAdoption(): void {
  if (timer !== undefined || !updatePending()) return;
  timer = setTimeout(() => {
    timer = undefined;
    void adoptStoredUpdates().catch((error: unknown) => {
      console.warn("replica: adopting an update failed", error);
    });
  }, ADOPT_DELAY_MS);
}

/** Test seam: the app is closed. */
export function resetAdoption(): void {
  libraryAnswered = false;
  clearTimeout(timer);
  timer = undefined;
}
