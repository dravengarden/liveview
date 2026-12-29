// Audio on the device outlives the server's interest in it.

import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";
import { getBlobRecord } from "./blobs.ts";
import { evictUnpinnedAudioToFit, freeAudio, keptAudioBytes, removeKeptAudio } from "./gc.ts";
import { idbRequest, withTxn } from "./idb.ts";
import { setNativeAudioCacheProbe } from "./media-bridge.ts";
import { pathRecord } from "./path-index.ts";
import { assertOpens, type Device, download, startDevice } from "./testing/device.ts";
import { bookFiles, type PublishedFile, withLists } from "./testing/library.ts";
import { getWorklist } from "./worklist.ts";

let device: Device;
beforeEach(async () => {
  device = await startDevice();
});
afterEach(() => device.close());

const library = (root: string, text: string, audio?: string): PublishedFile[] =>
  withLists(root, bookFiles("harbour", {
    "01.md": audio === undefined ? { text } : { text, audio },
    "02.md": { text: "The second tide.", audio: "tide two" },
  }));

const AUDIO = "harbour/text/en/01.md#audio";
const mediaOf = (files: readonly PublishedFile[]): PublishedFile[] =>
  files.filter((file) => file.path.startsWith("harbour/text/en/01.md#") &&
    (file.kind === "audio" || file.kind === "marks"));

test("audio the server lists no more stays, with its marks, whatever the limits say", async () => {
  const before = library("root-1", "The first tide.", "tide one");
  await device.fill("root-1", before);
  await device.fill("root-2", library("root-2", "The first tide."));
  await assertOpens(mediaOf(before));
  assert.equal(pathRecord(AUDIO)?.unlisted, 1);

  await evictUnpinnedAudioToFit(1);
  await freeAudio(1_000_000);
  await device.relaunch();
  await assertOpens(mediaOf(before));
  assert.equal((await getBlobRecord(before.find((file) => file.path.includes("02.md#audio"))?.hash ?? ""))?.present, 0);
  assert.equal(await keptAudioBytes(), "tide one".length);
});

test("only the reader removes it, and that frees the audio store too", async () => {
  setNativeAudioCacheProbe(() => true);
  const before = library("root-1", "The first tide.", "tide one");
  await device.fill("root-1", before);
  await device.fill("root-2", library("root-2", "The first tide."));
  assert.deepEqual((await getWorklist()).evict, []);
  await removeKeptAudio();
  assert.equal(await keptAudioBytes(), 0);
  assert.equal(pathRecord(AUDIO), undefined);
  const [audio, marks] = mediaOf(before);
  assert.equal(await getBlobRecord(audio?.hash ?? ""), undefined);
  assert.equal(await getBlobRecord(marks?.hash ?? ""), undefined);
  assert.deepEqual((await getWorklist()).evict, [audio?.hash]);
});

test("new speech replaces the old file only once it is stored", async () => {
  setNativeAudioCacheProbe(() => true);
  const before = library("root-1", "The first tide.", "tide one");
  const after = library("root-2", "The first tide.", "tide one, a new voice");
  await device.fill("root-1", before);
  await device.update("root-2", after);
  await device.relaunch();
  await assertOpens(mediaOf(before));
  const [oldAudio] = mediaOf(before);
  assert.deepEqual((await getWorklist()).evict, []);

  await device.storeAudio(after);
  await assertOpens(mediaOf(after));
  assert.equal(await getBlobRecord(oldAudio?.hash ?? ""), undefined);
  assert.deepEqual((await getWorklist()).evict, [oldAudio?.hash]);
});

test("audio of an older text is known to be of an older text", async () => {
  await device.fill("root-1", library("root-1", "The first tide.", "tide one"));
  await device.update("root-2", library("root-2", "The first tide, revised.", "tide one again"));
  const audio = pathRecord(AUDIO);
  const spoken = pathRecord("harbour/text/en/01.md#spoken");
  assert.ok(audio?.madeFor);
  assert.notEqual(audio.madeFor, spoken?.hash);
});

test("a file listed again is an ordinary download again", async () => {
  const before = library("root-1", "The first tide.", "tide one");
  await device.fill("root-1", before);
  await device.fill("root-2", library("root-2", "The first tide."));
  await device.fill("root-3", library("root-3", "The first tide.", "tide one"));
  assert.equal(pathRecord(AUDIO)?.unlisted, undefined);
  await download();
  await assertOpens(mediaOf(before));
});

/** Another tab applied a manifest; this one has not read it. */
async function otherTabChanges(path: string, unlisted: boolean): Promise<void> {
  const { unlisted: _known, ...record } = pathRecord(path) ?? assert.fail(path);
  await withTxn(["paths"], "readwrite", async (txn) => {
    await idbRequest(txn.objectStore("paths").put(unlisted ? { ...record, unlisted: 1 } : record));
  });
}

test("audio that another tab found unlisted is not freed", async () => {
  const before = library("root-1", "The first tide.", "tide one");
  await device.fill("root-1", before);
  await otherTabChanges(AUDIO, true);
  await freeAudio(1_000_000);
  await assertOpens(mediaOf(before));
  assert.equal(await keptAudioBytes(), "tide one".length);
});

test("audio that another tab found listed again is not removed", async () => {
  const before = library("root-1", "The first tide.", "tide one");
  await device.fill("root-1", before);
  await device.fill("root-2", library("root-2", "The first tide."));
  for (const { path } of mediaOf(before)) await otherTabChanges(path, false);
  await removeKeptAudio();
  await assertOpens(mediaOf(before));
});
