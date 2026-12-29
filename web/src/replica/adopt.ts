// Move stored paths to the version the server lists, once that version is
// stored, and delete what they replaced.

import { pwaNetworkAvailable } from "../pwa.ts";
import { downloadLimits } from "../retry-limits.ts";
import { serverGate } from "../server-gate.ts";
import { serverReachability } from "../serverReachability.ts";
import { audioInUse, noteAudioInUse } from "./audio-in-use.ts";
import { storedImages } from "./chapter-images.domain.ts";
import { dropBodies } from "./drop-bodies.ts";
import { idbRequest, withTxn } from "./idb.ts";
import { hydratePathIndex } from "./manifest.ts";
import { replicaIsOffline } from "./offline-probe.ts";
import {
  indexedRoot,
  pathRecord,
  pathRecordForHash,
  pathRecords,
  updatePathIndex,
} from "./path-index.ts";
import { steps, UNDER_WAY, writeRoot, writeStep } from "./path-store.ts";
import { currentReplicaPolicy, replicaUsable } from "./policy.ts";
import { type BlobRecord, STORE_BLOBS } from "./schema.domain.ts";
import { storedHashes } from "./stored-hashes.ts";
import { applied, awaitsBodies, settle, textsInQuestion } from "./update.domain.ts";
import { withWorklistLock } from "./worklist.ts";

function updatePending(): boolean {
  for (const rec of pathRecords().values()) if (rec.next || rec.unlisted) return true;
  return false;
}

/** The recording the player has open. Its file stays until another is played. */
export function setAudioInUse(hash: string | undefined): void {
  if (noteAudioInUse(hash)) scheduleAdoption();
}

/** Chapters with the same words in other places name other files. */
const textKey = (path: string, hash: string): string => `${path}\0${hash}`;

/** The images that stored chapter texts name, by {@link textKey}. */
let imagesOf: ReadonlyMap<string, readonly string[]> = new Map();

/** Chapters read in one go: enough to be quick, few enough that a write of
 *  someone else, and a read behind it, soon gets its turn. */
const TEXTS = 16;

/** Read what the chapters of the update name. */
async function readImages(): Promise<void> {
  const texts = textsInQuestion(pathRecords());
  if (texts.length === 0) return;
  const { present } = await storedHashes();
  const images = new Map<string, readonly string[]>();
  const unread: typeof texts[number][] = [];
  for (const text of texts) {
    const key = textKey(text.path, text.hash);
    const before = imagesOf.get(key);
    if (before) images.set(key, before);
    else if (present.has(text.hash)) unread.push(text);
  }
  for (let from = 0; from < unread.length; from += TEXTS) {
    const step = unread.slice(from, from + TEXTS);
    const rows = await withTxn([STORE_BLOBS], "readonly", (txn) =>
      Promise.all(step.map(({ hash }) =>
        idbRequest(txn.objectStore(STORE_BLOBS).get(hash) as IDBRequest<BlobRecord | undefined>))));
    step.forEach(({ path, hash }, at) => {
      const data = rows[at]?.data;
      if (data) images.set(textKey(path, hash), storedImages(path, data));
    });
  }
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

type Pass = "stale" | "done" | "again";

/** Take over what is complete now. Only the short steps that delete what was
 *  replaced include the bodies a reader may be waiting for. */
async function adoptPass(): Promise<Pass> {
  const root = indexedRoot();
  // Only a part of the manifest was written: what it lists is not known.
  if (root === UNDER_WAY) return "done";
  const { present } = await storedHashes();
  const inUse = audioInUse();
  const { changes } = settle(pathRecords(), (hash) => present.has(hash), {
    complete: currentReplicaPolicy().mode === "eager",
    images: (path, hash) => imagesOf.get(textKey(path, hash)),
    givenUp,
    inUse,
  });
  const released = new Set<string>();
  const planned = steps(changes);
  let pass: Pass = "done";
  for (const [at, step] of planned.entries()) {
    // The player opened a recording since: it may be one of these.
    if (audioInUse() !== inUse) {
      pass = "again";
      break;
    }
    const complete = at === planned.length - 1 && root !== null &&
      !awaitsBodies(applied(pathRecords(), step).values());
    const written = await writeStep(step, pathRecords(), root, complete
      ? (meta) => writeRoot(meta, root, false)
      : undefined);
    if (!written) {
      pass = "stale";
      break;
    }
    for (const { path } of step) {
      const old = pathRecord(path);
      if (old) released.add(old.hash);
    }
    updatePathIndex(step);
  }
  await dropBodies([...released].filter((hash) => !pathRecordForHash(hash)), root);
  return pass;
}

/** Adopt every update that is stored completely. Another tab may have changed
 *  the library meanwhile; then the records are read again first. */
export async function adoptStoredUpdates(): Promise<void> {
  if (!replicaUsable()) return;
  let rereads = 0;
  while (updatePending()) {
    await readImages();
    const pass = await withWorklistLock(adoptPass);
    if (pass === "done") return;
    if (pass === "stale") {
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
