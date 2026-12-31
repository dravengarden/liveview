import assert from "node:assert/strict";
import { test } from "node:test";
import { nativeEventMatches, nativeNowPlaying, nativeQueueBatches, nativeSessionQueue, nativeTrack, queuedNativeTrack } from "./native-queue.domain.ts";
import type { NowPlaying } from "./playback.domain.ts";
import type { ChapterVoices, VoiceChoice } from "./voice-model.domain.ts";
import type { NativePlaybackSnapshot } from "../native-audio.domain.ts";

const base: NowPlaying = {
  bookSlug: "book", bookLabel: "Book", chapterPath: "book/1.md", chapterLabel: "One",
  rendition: "text", lang: "en", cover: true, voice: "heart", marksHash: "old",
};
const voice = (id: string): VoiceChoice => ({
  id, label: id, status: "ready", audio_hash: `${id}-audio`, marks_hash: `${id}-marks`, bytes: 123,
});
const chapter: ChapterVoices = {
  id: "text/en/2.md", default_voice: "heart", voices: [voice("heart"), voice("bella")],
};
const track = { path: "book/2.md", label: "Two" };
const make = (value: ChapterVoices, preference = "bella") =>
  queuedNativeTrack(base, track, new Map([[value.id, value]]), preference, 1.5, "https://example.test", true);

test("native queue resolves each chapter's voice, hash, timing identity, and integrity bytes together", () => {
  const queued = make(chapter)!;
  assert.equal(queued.url, "https://example.test/api/blob/bella-audio");
  assert.equal(queued.hash, "bella-audio");
  assert.equal(queued.bytes, 123);
  assert.equal(queued.position, 0);
  assert.equal(queued.rate, 1.5);
  assert.deepEqual(nativeNowPlaying(queued.context), {
    ...base, chapterPath: track.path, chapterLabel: track.label, voice: "bella", marksHash: "bella-marks",
  });
});

test("explicit chapter policy wins; unready selected voices leave a hole without skipping chapters", () => {
  assert.equal(make({
    ...chapter, effective: { sources: { default_voice: "book.chapter" } },
  })?.hash, "heart-audio");
  assert.equal(make({ ...chapter, voices: [voice("heart"), { ...voice("bella"), status: "running" }] }), null);
  assert.equal(make({ ...chapter, id: "audio/en/2.md" }), null, "renditions never share a track accidentally");
});

test("resume hints are resolved for the selected voice and timing identity", () => {
  const queued = queuedNativeTrack(base, track, new Map([[chapter.id, chapter]]), "bella", 1, "https://example.test", false,
    np => np.voice === "bella" && np.marksHash === "bella-marks" ? 27 : 0);
  assert.equal(queued?.position, 27);
});

test("last chapter uses the same cached payload; metadata is opaque JSON", () => {
  const np = { ...base, chapterLabel: `Quote ' and \\ and </script>` };
  const loaded = nativeTrack(np, { audioHash: "cached", audioBytes: 42 }, 19, 2, "https://example.test", true);
  assert.equal(loaded.url, "https://example.test/api/blob/cached");
  assert.deepEqual(nativeNowPlaying(loaded.context), np);
  assert.equal(nativeNowPlaying('{"chapterPath":"wrong"}'), null);
  assert.equal(nativeNowPlaying("bad JSON"), null);
});

test("native event ownership prevents stale clocks and duplicate advancement", () => {
  assert.equal(nativeEventMatches({}, null, 0), true, "old shells remain compatible");
  assert.equal(nativeEventMatches({ queueId: "old", index: 1 }, "new", 1), false);
  assert.equal(nativeEventMatches({ queueId: "new", index: 1 }, "new", 2), false);
  assert.equal(nativeEventMatches({ queueId: "new", index: 2 }, "new", 2), true);
});

test("page reload uses the native current chapter with this device's matching spine", () => {
  const q = [{ path: base.chapterPath, label: base.chapterLabel }, track];
  const snapshot = { context: JSON.stringify({ ...base, chapterPath: track.path }), index: 1 } as NativePlaybackSnapshot;
  assert.deepEqual(nativeSessionQueue(snapshot, { nowPlaying: base, queue: q }), q);
  assert.deepEqual(nativeSessionQueue(snapshot, { nowPlaying: { ...base, lang: "zh" }, queue: q }), []);
  assert.deepEqual(nativeSessionQueue({ ...snapshot, index: 3 }, { nowPlaying: base, queue: q }), []);
});

test("ready chapters without voice choices queue their default audio in both renditions", () => {
  for (const rendition of ["text", "audio"]) {
    const rel = rendition === "audio" ? "2.spoken.md" : "2.md";
    const id = rendition + "/en/" + rel;
    const unnamed: ChapterVoices = { id, default_voice: "heart", voices: [], status: "ready" };
    const queue = (entry: ChapterVoices, indexed: boolean) => queuedNativeTrack(
      { ...base, rendition }, { ...track, path: "book/" + rel }, new Map([[id, entry]]),
      "bella", 1, "https://example.test", false, np => np.voice ? 0 : 17, undefined,
      path => indexed && path === rel ? { audioHash: "default", audioBytes: 42, marksHash: "timing" } : undefined,
    );
    const cached = queue(unnamed, true);
    assert.equal(cached?.url, "https://example.test/api/blob/default");
    assert.equal(cached?.bytes, 42);
    assert.equal(cached?.position, 17);
    assert.equal(nativeNowPlaying(cached?.context)?.voice, undefined);
    assert.equal(nativeNowPlaying(cached?.context)?.marksHash, undefined);
    assert.equal(queue(unnamed, false)?.url, "https://example.test/api/audio?path=book%2F" + rel + "&lang=en&rendition=" + rendition);
    assert.equal(queue({ ...unnamed, silent: true }, true), null);
    assert.equal(queue({ ...unnamed, status: "running" }, true), null);
    assert.equal(queue({ ...unnamed, voices: [{ ...voice("bella"), status: "queued" }] }, true), null);
  }
});

test("published recording bundles and ready untimed voices keep their own audio", () => {
  const recording = { ...voice("@recording"), marks_hash: "bundle" };
  const published = make({ ...chapter, recording });
  assert.equal(published?.hash, recording.audio_hash);
  assert.equal(nativeNowPlaying(published?.context)?.marksHash, "bundle");
  const untimed = make({ ...chapter, voices: [{ ...voice("bella"), marks_hash: null }] });
  assert.equal(untimed?.hash, "bella-audio");
  assert.equal(nativeNowPlaying(untimed?.context)?.untimed, true);
});

test("an offline catalog miss only continues indexed default playback", () => {
  const indexed = (np: NowPlaying, preference: string | null) => queuedNativeTrack(
    np, track, null, preference, 1, "https://example.test", false, undefined, undefined,
    () => ({ audioHash: "downloaded", audioBytes: 81 }),
  );
  const unnamed = { ...base, voice: undefined, marksHash: undefined };
  assert.equal(indexed(unnamed, null)?.hash, "downloaded");
  assert.equal(indexed(unnamed, "bella"), null);
  assert.equal(indexed(base, null), null);
});

test("the first handoff crosses a batch boundary before yielding", () => {
  assert.deepEqual([...nativeQueueBatches(42, 5)], [
    { start: 6, end: 22, yieldAfter: false },
    { start: 22, end: 38, yieldAfter: true },
    { start: 38, end: 42, yieldAfter: true },
    { start: 0, end: 5, yieldAfter: true },
  ]);
  assert.deepEqual([...nativeQueueBatches(1, 0)], []);
});
