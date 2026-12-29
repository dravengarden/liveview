// What happens when the device has no room. Audio goes first, because it can be
// fetched again file by file; text and images are never deleted for room. When
// nothing is left to give up, downloads stop and the reader is told.

import { memoryStore, type ReadableStore } from "../_store/store.domain.ts";
import { putBlob } from "./blobs.ts";
import { freeAudio } from "./gc.ts";
import { isQuotaExceeded } from "./idb.ts";
import { setPersistFullSizeArtwork } from "./policy.ts";
import { isArtworkKind, type BlobRecord } from "./schema.domain.ts";

/** Freed at once, so that a full device does not ask again for every file. */
const ROOM_BYTES = 64 * 1024 * 1024;
/** A full device is asked again after this long; its reader may have made room. */
const FULL_RETRY_MS = 10 * 60_000;
/** The audio store deletes its files in its own time. */
const ROOM_DELAY_MS = 5_000;

const full = memoryStore(false);
let waitUntil = 0;
let waitingForOptional = false;
/** Large pictures are not stored until there may be room again. */
let withoutPictures = false;

function storePictures(): void {
  if (!withoutPictures) return;
  withoutPictures = false;
  setPersistFullSizeArtwork(true);
}

/** Whether downloads stopped because the device is full. */
export const storageFull: ReadableStore<boolean> = full;

/** How long downloads must wait for room; 0 when they need not. After the wait,
 *  pictures are tried again as well. */
export function waitForRoomMs(now: number, scope: "all" | "text" = "all"): number {
  if (now >= waitUntil) storePictures();
  if (scope === "text" && waitingForOptional) return 0;
  return Math.max(0, waitUntil - now);
}

/** A body was stored. A smaller one may still fit where the last one did not,
 *  so this ends no wait. */
export function noteStored(now: number): void {
  if (now < waitUntil) return;
  storePictures();
  full.set(false);
}

/** Make room for a body of this kind. False when nothing could be given up. */
export async function makeRoom(kind: string, now: number): Promise<boolean> {
  waitingForOptional = false;
  if (await freeAudio(ROOM_BYTES) > 0) {
    waitUntil = now + ROOM_DELAY_MS;
    return true;
  }
  waitingForOptional = isArtworkKind(kind) || kind === "bundle";
  if (isArtworkKind(kind) && kind !== "card-backdrop") {
    // The text that does fit is worth more than a large picture.
    withoutPictures = true;
    setPersistFullSizeArtwork(false);
  }
  waitUntil = now + FULL_RETRY_MS;
  full.set(true);
  return false;
}

/** The reader wants the downloads tried again, room or not. */
export function forgetFullDevice(): void {
  waitUntil = 0;
  storePictures();
  full.set(false);
}

/** Store a body, giving up audio for it if need be. Whether it is stored. */
export async function storeBody(record: BlobRecord): Promise<boolean> {
  try {
    await putBlob(record);
  } catch (error) {
    if (!isQuotaExceeded(error)) throw error;
    if (!await makeRoom(record.kind, Date.now())) return false;
    try {
      await putBlob(record);
    } catch (again) {
      if (isQuotaExceeded(again)) return false;
      throw again;
    }
  }
  noteStored(Date.now());
  return true;
}
