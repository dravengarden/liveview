// The audio switch of a book: what the reader sees of it, and that a tap without
// a network is delivered later.

import assert from "node:assert/strict";
import { test } from "node:test";
import { bookAudioTexts } from "@/playback/book-audio-texts.domain.ts";
import { installMemoryIndexedDB } from "@/replica/testing/memory-idb.ts";
import { serverGate } from "@/server-gate.ts";
import { withDocument } from "@/testing/dom.ts";
import { bookAudio, bookAudioState } from "./book-audio.domain.ts";
import type { SpeechCatalog, VoiceChoice } from "./voice-model.domain.ts";

const catalog = (
  on: boolean | undefined,
  statuses: readonly (VoiceChoice["status"] | "silent")[],
): SpeechCatalog => ({
  ...(on === undefined ? {} : { audio_on: on }),
  chapters: statuses.map((status, i) => ({
    id: `text/en/${i}.md`,
    default_voice: "one",
    voices: [
      { id: "two", label: "Two", status: "ready", audio_hash: "a", marks_hash: "m", bytes: 1 },
      {
        id: "one", label: "One", status: status === "silent" ? "available" : status,
        audio_hash: null, marks_hash: null, bytes: null,
      },
    ],
    ...(status === "silent" ? { silent: true } : {}),
  })),
  policies: {},
  installed_voices: [],
  bitrates_kbps: [],
});

test("the switch tells what is made of the shown edition, and what can be done", () => {
  const seen = (on: boolean | undefined, ...statuses: Parameters<typeof catalog>[1]) => {
    const state = bookAudioState(bookAudio(catalog(on, statuses), null), "text", "en");
    return state && bookAudioTexts(state, (key, values) => `${key} ${JSON.stringify(values ?? {})}`);
  };
  const said = (...of: Parameters<typeof seen>) => {
    const texts = seen(...of);
    return texts && [texts.text, ...texts.actions.map(({ label, on }) => `${label.split(" ")[0]} ${on}`)];
  };
  assert.deepEqual(said(false, "available", "available", "silent"), [
    'bookAudio.none {"total":2}', "bookAudio.make true",
  ]);
  assert.deepEqual(said(false, "ready", "available"), [
    'bookAudio.some {"done":1,"total":2}', "bookAudio.make true",
  ]);
  assert.deepEqual(said(true, "ready", "running", "queued", "failed"), [
    'bookAudio.making {"done":1,"total":4}', "bookAudio.stop false",
  ]);
  assert.deepEqual(said(true, "ready", "failed"), [
    'bookAudio.failed {"n":1}', "bookAudio.tryAgain true", "bookAudio.stop false",
  ]);
  assert.deepEqual(said(true, "ready"), ['bookAudio.some {"done":1,"total":1}', "bookAudio.stop false"]);
  // Nothing is offered by a server without the switch, or where nothing is spoken.
  assert.equal(said(undefined, "available"), null);
  assert.equal(said(false, "silent"), null);
  assert.equal(bookAudio({ ...catalog(false, ["available"]), speech_engine: false }, null), null);
});

test("a book that names no voices tells how far each chapter is", () => {
  const kind = (...statuses: VoiceChoice["status"][]) => {
    const { chapters, ...book } = catalog(true, statuses);
    const unnamed = chapters.map((chapter, i) => ({ ...chapter, voices: [], status: statuses[i]! }));
    return bookAudioState(bookAudio({ ...book, chapters: unnamed }, null), "text", "en");
  };
  assert.deepEqual(kind("ready", "queued"), { kind: "making", total: 2, done: 1 });
  assert.deepEqual(kind("ready", "failed"), { kind: "failed", failed: 1 });
  assert.deepEqual(kind("ready", "ready"), { kind: "made", total: 2, done: 2 });
});

test("a tap without a network shows at once, and reaches the server later", () =>
  withDocument(async () => {
    installMemoryIndexedDB();
    const { bookAudioStore, requestBookAudio } = await import("./book-audio.ts");
    const { flushSyncQueue, restoreQueueFromDatabase, startSyncQueue } = await import("@/syncQueue.ts");
    startSyncQueue();
    await restoreQueueFromDatabase();
    const real = globalThis.fetch;
    const settled = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 20));
    let online = true;
    let on = false;
    const puts: unknown[] = [];
    const server = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
      if (!online) throw new TypeError("network is down");
      const url = String(input);
      if (init?.method === "PUT") {
        const body = JSON.parse(String(init.body)) as { on: boolean };
        puts.push([url, body]);
        on = body.on;
        return new Response(null, { status: 204 });
      }
      return url.endsWith("/api/speech/harbour")
        ? Response.json(catalog(on, on ? ["running", "queued"] : ["available", "available"]))
        : new Response(null, { status: 404 });
    };
    // SAFETY: only called.
    globalThis.fetch = server as typeof fetch;
    const stop = bookAudioStore("harbour").subscribe(() => undefined);
    const kind = (): string | undefined =>
      bookAudioState(bookAudioStore("harbour").get(), "text", "en")?.kind;
    try {
      await settled();
      assert.equal(kind(), "off");
      online = false;
      requestBookAudio("harbour", { on: true, first: "text/en/1.md" });
      assert.equal(kind(), "requested");
      await settled();
      assert.equal(kind(), "requested");
      // Another tap, still offline: the last choice is what is sent.
      requestBookAudio("harbour", { on: false });
      assert.equal(kind(), "off");
      const before = Date.now();
      requestBookAudio("harbour", { on: true, first: "text/en/1.md" });
      await settled();
      online = true;
      serverGate.answered();
      await flushSyncQueue();
      await settled();
      assert.equal(kind(), "making");
      const [[url, body]] = puts as [[string, { on: boolean; first: string; ts: number }]];
      assert.equal(puts.length, 1);
      assert.equal(url, "/api/audio/harbour");
      assert.equal(body.on, true);
      assert.equal(body.first, "text/en/1.md");
      assert.ok(body.ts >= before, "the time of the tap, for the server to compare");
    } finally {
      stop();
      globalThis.fetch = real;
      serverGate.answered();
    }
  }));
