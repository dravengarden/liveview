import assert from "node:assert/strict";
import { test } from "node:test";
import { contentsAudio, contentsSnapshotScope, contentsSpine } from "./contents.domain";
import { bookAudioPlan } from "./book-plan.domain";
import { loadContentsTree } from "./contents";
import { audioPreloadPlan } from "./preload.domain";
import type { TreeNode } from "@/types/content.domain";
import { selectPreferredVoice, type ChapterVoices } from "./voice-model.domain";

test("background status refresh preserves book and documentation directory depth", () => {
  const chapter: TreeNode = { name: "One", path: "book/one.md", is_dir: false, children: [] };
  const root: TreeNode = { name: "Book", path: "book", is_dir: true, children: [chapter] };
  assert.deepEqual(contentsSnapshotScope([chapter], [root], "book"), [chapter]);
  assert.deepEqual(contentsSnapshotScope([root], [root], "book"), [root]);
  assert.deepEqual(contentsSnapshotScope([chapter], [], "book"), [chapter]);
});

test("contents returns titles and metadata with one request and keeps refresh failures explicit", async () => {
  const original = globalThis.fetch;
  const expected = [{ name: "One", path: "book/one.md", children: [], is_dir: false, audio: { en: { id: "text/en/one.md", default_voice: "heart", voices: [] } } }];
  const calls: string[] = [];
  globalThis.fetch = async (input, options) => {
    calls.push(String(input));
    if (options?.signal) assert.equal(options.cache, "no-store");
    return Response.json(expected);
  };
  try {
    assert.deepEqual(await loadContentsTree("book", "text"), expected);
    assert.equal(calls.length, 1);
    assert.ok(calls[0]?.endsWith("/api/contents/book?rendition=text"));
    calls.length = 0;
    assert.deepEqual(await loadContentsTree("book", "text", true), expected);
    assert.deepEqual(calls, ["/api/contents/book?rendition=text"]);
    globalThis.fetch = async () => new Response(null, { status: 503 });
    await assert.rejects(loadContentsTree("book", "text", true), /refresh unavailable/);
  } finally {
    globalThis.fetch = original;
  }
});

test("contents follows article defaults and never borrows another voice's ready state", () => {
  const chapter: ChapterVoices = {
    id: "text/en/one.md", default_voice: "heart",
    voices: [
      { id: "heart", label: "Heart", status: "ready", audio_hash: "audio", marks_hash: "marks", bytes: 10 },
      { id: "bella", label: "Bella", status: "queued", audio_hash: null, marks_hash: null, bytes: null },
    ],
  };
  assert.equal(selectPreferredVoice(chapter, "bella")?.status, "queued");
  chapter.effective = { sources: { default_voice: "rendition.chapter" } };
  assert.equal(selectPreferredVoice(chapter, "bella")?.id, "heart");
  assert.equal(selectPreferredVoice(chapter, "bella", "bella")?.id, "bella");
});

test("title snapshots synchronously supply language and voice-specific durations", () => {
  const heart = { id: "heart", label: "Heart", status: "ready" as const, audio_hash: "a", marks_hash: "m", bytes: 10, seconds: 92.345 };
  const bella = { ...heart, id: "bella", seconds: 80 };
  const tree: TreeNode[] = [{ name: "Book", path: "book", is_dir: true, children: [
    { name: "One", path: "book/one.md", is_dir: false, children: [], audio: { en: { id: "text/en/one.md", default_voice: "heart", voices: [heart, bella] } } },
  ] }];
  assert.equal(contentsAudio(tree, "en", null).get("book/one.md")?.seconds, 92.345);
  assert.equal(contentsAudio(tree, "en", "bella").get("book/one.md")?.seconds, 80);
  assert.equal(contentsAudio(tree, "en", "bella", "heart", "book/one.md").get("book/one.md")?.seconds, 92.345);
  assert.equal(contentsAudio(tree, "fr", null).size, 0);
  assert.equal(contentsAudio([{ name: "Old", path: "old", is_dir: false, children: [] }], "en", null).size, 0);
});

test("the chapters are counted in the whole book, not only among those with audio", () => {
  const chapter = (path: string, audio?: TreeNode["audio"]): TreeNode => ({
    name: path, path, is_dir: false, children: [], ...(audio ? { audio } : {}),
  });
  const heard = (path: string): TreeNode => chapter(path, {
    en: {
      id: path,
      default_voice: "heart",
      voices: [{ id: "heart", label: "Heart", status: "ready", audio_hash: path, marks_hash: "m", bytes: 1 }],
    },
  });
  // The open chapter and the one after it have no audio.
  const tree: TreeNode[] = [heard("book/1.md"), {
    name: "Part", path: "book/part", is_dir: true, children: [chapter("book/part/2.md"), chapter("book/part/3.md")],
  }, heard("book/4.md"), heard("book/5.md")];
  const plan = bookAudioPlan(contentsSpine(tree), contentsAudio(tree, "en", null), "book/part/2.md");
  assert.deepEqual(plan.paths, ["book/1.md", "book/part/2.md", "book/part/3.md", "book/4.md", "book/5.md"]);
  const { order, later } = audioPreloadPlan(plan.paths, plan.focus, "book", true);
  assert.deepEqual(order, ["book/part/2.md", "book/part/3.md", "book/4.md"]);
  assert.deepEqual([...later].sort(), ["book/1.md", "book/5.md"]);
});

test("a saved voice cannot queue synthesis over a published recording", () => {
  const recording = { id: "default", label: "Reader", status: "ready" as const, audio_hash: "track", marks_hash: "timings", bytes: 40 };
  const chapter: ChapterVoices = {
    id: "text/en/one.md", default_voice: recording.id, recording,
    voices: [{ id: "other", label: "Other", status: "available", audio_hash: null, marks_hash: null, bytes: null }],
  };
  assert.equal(selectPreferredVoice(chapter, "other"), recording);
  assert.equal(selectPreferredVoice(chapter, null), recording);
});
