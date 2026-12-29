import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";
import { adoptStoredUpdates, setAudioInUse } from "../replica/adopt.ts";
import { getBlobRecord, noteVoice } from "../replica/blobs.ts";
import { type Device, startDevice } from "../replica/testing/device.ts";
import { bookFiles, type PublishedFile, withLists } from "../replica/testing/library.ts";
import { keptBookAudio } from "./device-audio.ts";
import { type KeptAudio, type KeptBook, keptFor } from "./kept-audio.domain.ts";
import { queuedNativeTrack } from "./native-queue.domain.ts";
import type { NowPlaying } from "./playback.domain.ts";
import type { ChapterVoices } from "./voice-model.domain.ts";

const CHAPTER = "text/en/01.md";
const kept = (more: Partial<KeptAudio> = {}): KeptAudio => ({
  audioHash: "old",
  audioBytes: 10,
  marksHash: "old-marks",
  voice: undefined,
  standard: true,
  replacedBy: undefined,
  ...more,
});
const book = (audio: KeptAudio, stored: string[] = ["old"]): KeptBook => ({
  chapters: new Map([[CHAPTER, [audio]]]),
  stored: (hash) => stored.includes(hash),
});

test("a kept recording stands in for its replacement, never for another voice", () => {
  const voice = (id: string, audio_hash: string | null) => ({ chapter: CHAPTER, standardVoice: "ada", voice: { id, audio_hash } });
  assert.equal(keptFor(book(kept({ replacedBy: "new" })), voice("ada", "new"))?.audioHash, "old");
  assert.equal(keptFor(book(kept({ replacedBy: "new" }), ["old", "new"]), voice("ada", "new")), undefined);
  assert.equal(keptFor(book(kept({ voice: "ada" })), voice("ada", null))?.audioHash, "old");
  assert.equal(keptFor(book(kept({ voice: "bea" })), voice("ada", null)), undefined);
  assert.equal(keptFor(book(kept()), voice("ada", null))?.audioHash, "old");
  assert.equal(keptFor(book(kept()), voice("bea", null)), undefined);
  assert.equal(keptFor(book(kept({ standard: false })), voice("ada", null)), undefined);
  assert.equal(keptFor(book(kept()), { chapter: "text/en/02.md" }), undefined);
});

test("the queue of the native player names kept files, untimed when the text changed", () => {
  const base: NowPlaying = {
    bookSlug: "harbour", bookLabel: "Harbour", cover: false, chapterPath: "harbour/00.md", chapterLabel: "0",
    lang: "en", rendition: "text",
  };
  const chapter: ChapterVoices = {
    id: CHAPTER,
    default_voice: "ada",
    voices: [{ id: "ada", label: "Ada", status: "queued", audio_hash: null, marks_hash: null, bytes: null }],
  };
  const queued = (audio: KeptAudio) =>
    queuedNativeTrack(
      { ...base, untimed: true }, { path: "harbour/01.md", label: "1" }, new Map([[CHAPTER, chapter]]),
      null, 1, "http://library.test", false, undefined, book(audio),
    );
  const timed = queued(kept({ voice: "ada" }));
  assert.equal(timed?.hash, "old");
  assert.deepEqual(JSON.parse(timed?.context ?? ""), {
    ...base, chapterPath: "harbour/01.md", chapterLabel: "1", voice: "ada", marksHash: "old-marks",
  });
  const untimed = queued(kept({ voice: "ada", marksHash: undefined }));
  const context = JSON.parse(untimed?.context ?? "") as NowPlaying;
  assert.equal(context.untimed, true);
  assert.equal(context.marksHash, undefined);
});

let device: Device;
beforeEach(async () => {
  device = await startDevice();
});
afterEach(async () => {
  setAudioInUse(undefined);
  await device.close();
});

const library = (root: string, text: string, audio?: string): PublishedFile[] =>
  withLists(root, bookFiles("harbour", { "01.md": audio === undefined ? { text } : { text, audio } }));
const audioOf = (files: readonly PublishedFile[]): string =>
  files.find((file) => file.kind === "audio")?.hash ?? "";

test("the device knows its kept recording, its voice, and whether its marks still fit", async () => {
  const before = library("root-1", "The first tide.", "tide one");
  await device.fill("root-1", before);
  await noteVoice(audioOf(before), "ada");
  assert.equal((await keptBookAudio("harbour")).chapters.size, 0);

  const sameText = library("root-2", "The first tide.", "tide one again");
  await device.update("root-2", sameText);
  const [waiting] = (await keptBookAudio("harbour")).chapters.get(CHAPTER) ?? [];
  assert.equal(waiting?.audioHash, audioOf(before));
  assert.equal(waiting?.voice, "ada");
  assert.equal(waiting?.replacedBy, audioOf(sameText));
  assert.ok(waiting?.marksHash);

  await device.update("root-3", library("root-3", "The first tide, revised."));
  const [older] = (await keptBookAudio("harbour")).chapters.get(CHAPTER) ?? [];
  assert.equal(older?.audioHash, audioOf(before));
  assert.equal(older?.marksHash, undefined, "the marks point into the older text");
});

test("a recording that is playing is replaced after it", async () => {
  const before = library("root-1", "The first tide.", "tide one");
  const after = library("root-2", "The first tide.", "tide one again");
  await device.fill("root-1", before);
  setAudioInUse(audioOf(before));
  await device.fill("root-2", after);
  assert.equal((await getBlobRecord(audioOf(before)))?.present, 1);
  setAudioInUse(audioOf(after));
  await adoptStoredUpdates();
  assert.equal(await getBlobRecord(audioOf(before)), undefined);
});

test("a manifest that arrives while a recording plays does not replace it either", async () => {
  const before = library("root-1", "The first tide.", "tide one");
  const after = library("root-2", "The first tide.", "tide one again");
  await device.fill("root-1", before);
  setAudioInUse(audioOf(before));
  await device.fill("root-2", after);
  await device.update("root-3", library("root-3", "The first tide, revised.", "tide one again"));
  assert.equal((await getBlobRecord(audioOf(before)))?.present, 1);
  setAudioInUse(undefined);
  await adoptStoredUpdates();
  assert.equal(await getBlobRecord(audioOf(before)), undefined);
  assert.equal((await getBlobRecord(audioOf(after)))?.present, 1);
});
