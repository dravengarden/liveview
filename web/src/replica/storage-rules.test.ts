// What a device without room gives up, and what it never does.

import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";
import { getBlobRecord, putBlob } from "./blobs.ts";
import { persistBodyForKind } from "./policy.ts";
import { evictUnpinnedAudioToFit } from "./gc.ts";
import { pullMissingTextArt } from "./mod.ts";
import { forgetFullDevice, makeRoom, noteStored, storageFull, waitForRoomMs } from "./storage.ts";
import { assertOpens, type Device, download, startDevice } from "./testing/device.ts";
import { bookFiles, type PublishedFile, withLists } from "./testing/library.ts";

let device: Device;
beforeEach(async () => {
  device = await startDevice();
});
afterEach(() => device.close());

const audioRow = (hash: string, mtime: number, more: { pinned?: 1; present?: 0 } = {}) => ({
  hash,
  kind: "audio",
  bytes: 6,
  pinned: more.pinned ?? 0 as const,
  mtime,
  present: more.present ?? 1 as const,
});

const FIRST = withLists("root-1", bookFiles("harbour", {
  "01.md": { text: "The first tide.", audio: "tide one" },
}));
const SECOND = withLists("root-2", bookFiles("harbour", {
  "01.md": { text: "The first tide, and much more than there was before.", audio: "tide one" },
  "02.md": { text: "The second tide.", audio: "tide two" },
}));

const storedBytes = (files: readonly PublishedFile[]): number =>
  files.reduce((sum, file) => sum + (file.kind === "audio" ? 0 : new TextEncoder().encode(file.body).length), 0);

const present = async (hash: string): Promise<number | undefined> =>
  (await getBlobRecord(hash))?.present;

test("audio over the limit goes least recently played first, protected files never", async () => {
  await putBlob(audioRow("pinned", 0, { pinned: 1 }));
  await putBlob(audioRow("oldest", 1));
  await putBlob(audioRow("newest", 2));
  await evictUnpinnedAudioToFit(12);
  assert.equal(await present("pinned"), 1);
  assert.equal(await present("oldest"), 0);
  assert.equal(await present("newest"), 1);
});

test("a full device gives up audio, never text or images", async () => {
  await device.fill("root-1", FIRST);
  await putBlob(audioRow("spare", 1));
  assert.equal(await makeRoom("text", Date.now()), true);
  assert.equal(await present("spare"), 0);
  assert.equal(storageFull.get(), false);
  await assertOpens(FIRST.filter((file) => file.kind !== "audio"));
});

test("with nothing left to give up, downloads stop, the reader is told, and the library stands", async () => {
  const quiet = (files: readonly PublishedFile[]): PublishedFile[] =>
    files.filter((file) => file.kind !== "audio");
  await device.update("root-1", quiet(FIRST));
  device.idb.setQuotaBytes(storedBytes(FIRST) + 10);
  await device.update("root-2", quiet(SECOND));
  assert.equal(storageFull.get(), true);
  await assertOpens(quiet(FIRST));

  // It does not go on asking for what it cannot keep.
  device.server.calls.length = 0;
  await pullMissingTextArt();
  assert.deepEqual(device.server.calls, []);

  device.idb.setQuotaBytes(null);
  forgetFullDevice();
  await download();
  assert.equal(storageFull.get(), false);
  await assertOpens(quiet(SECOND));
});

test("a small body that still fits does not end the wait for room", async () => {
  await makeRoom("text", 1_000);
  noteStored(2_000);
  assert.equal(storageFull.get(), true);
  assert.ok(waitForRoomMs(2_000) > 0);
  noteStored(1_000 + 10 * 60_000);
  assert.equal(storageFull.get(), false);
});

test("images are downloaded again on the reader's wish, on a later success and after the wait", async () => {
  await makeRoom("asset", 1_000);
  assert.equal(persistBodyForKind("asset"), false);
  noteStored(2_000);
  assert.equal(persistBodyForKind("asset"), false);
  forgetFullDevice();
  assert.equal(persistBodyForKind("asset"), true);

  await makeRoom("cover", 1_000);
  noteStored(1_000 + 10 * 60_000);
  assert.equal(persistBodyForKind("cover"), true);

  // With only images left to download, no success comes before them.
  await makeRoom("asset", Date.now() - 10 * 60_000);
  device.server.publish("root-1", FIRST);
  await device.update("root-1", FIRST);
  await assertOpens(FIRST.filter((file) => file.kind === "asset"));
});

test("a rejected card picture cannot block a later text download", async () => {
  await makeRoom("card-backdrop", Date.now());
  const files = bookFiles("harbour", { "03.md": { text: "Low water" } }).filter(f => f.kind === "text");
  await device.update("later", files);
  assert.equal(await present(files[0]!.hash), 1);
});
