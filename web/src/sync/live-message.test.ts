import { test } from "bun:test";
import assert from "node:assert/strict";
import type { WsMessage } from "@/types/protocol.domain";
import { parseLiveMessage } from "./live-message.ts";

const parse = (frame: unknown) => parseLiveMessage(JSON.stringify(frame));
const chapter = { name: "Tides", path: "harbour/01.md", is_dir: false, children: [], titles: null };

test("every message of the server is understood", () => {
  const messages: WsMessage[] = [
    { type: "ContentUpdate", path: "harbour/01.md", lang: "en", file_type: "markdown", content: "" },
    { type: "TreeUpdate", tree: [{ name: "Harbour", path: "harbour", is_dir: true, children: [chapter] }] },
    { type: "SettingUpdate", key: "audio.rate", value: "1.5" },
    { type: "AppVersion", version: "abc" },
    { type: "LibraryUpdate", revision: 7 },
  ];
  for (const message of messages) assert.deepEqual(parse(message), { kind: "message", message });
  const ready = { type: "chapter-ready", book: "harbour", rendition: "audio", lang: "en", path: "01.md" };
  assert.deepEqual(parse(ready), { kind: "message", message: ready });
});

test("a changed speech policy names no chapter", () => {
  assert.deepEqual(parse({ type: "chapter-ready", book: "harbour", rendition: null }), {
    kind: "message",
    message: { type: "chapter-ready", book: "harbour", rendition: "", lang: "", path: "" },
  });
});

test("what a newer server adds does not disturb this reader", () => {
  assert.deepEqual(parse({ type: "TideTable", heights: [1, 2] }), { kind: "unknown" });
  assert.deepEqual(parse({ type: "toString" }), { kind: "unknown" });
  assert.deepEqual(parse({ type: "LibraryUpdate", revision: 7, by: "phone" }), {
    kind: "message",
    message: { type: "LibraryUpdate", revision: 7 },
  });
  // The file types it knows are shown, the others are named as unsupported.
  const update = { type: "ContentUpdate", path: "a", lang: "en", content: "x" };
  assert.deepEqual(parse({ ...update, file_type: "hologram" }), {
    kind: "message",
    message: { ...update, file_type: "unknown" },
  });
});

test("a malformed message is told apart, and carries its reason", () => {
  for (
    const frame of [
      null,
      [],
      { path: "a" },
      { type: "ContentUpdate", path: "a", lang: "en", file_type: "markdown" },
      { type: "TreeUpdate", tree: { error: "busy" } },
      { type: "TreeUpdate", tree: [{ name: "Harbour" }] },
      { type: "SettingUpdate", key: "audio.rate", value: 1.5 },
      { type: "LibraryUpdate", revision: "7" },
    ]
  ) {
    const parsed = parse(frame);
    assert.ok(parsed.kind === "malformed" && parsed.cause, JSON.stringify(frame));
  }
  assert.equal(parseLiveMessage("<!doctype html>").kind, "malformed");
  assert.equal(parseLiveMessage(new ArrayBuffer(2)).kind, "malformed");
});

test("the socket hands on what it understands and only that", async () => {
  const { withDocument } = await import("@/testing/dom.ts");
  await withDocument(async () => {
    const sockets: { onmessage?: (event: { data: unknown }) => void }[] = [];
    globalThis.fetch = (() =>
      Promise.resolve(new Response(null, { status: 404 }))) as unknown as typeof fetch;
    class FakeSocket {
      onmessage?: (event: { data: unknown }) => void;
      constructor() {
        sockets.push(this);
      }
      close(): void {}
    }
    Reflect.set(globalThis, "WebSocket", FakeSocket);
    const { openLiveUpdates } = await import("./live-updates.ts");
    const contents: unknown[] = [];
    const trees: unknown[] = [];
    const logged: unknown[] = [];
    const realError = console.error;
    console.error = (...args: unknown[]) => void logged.push(args[0]);
    Object.defineProperty(navigator, "onLine", { value: false, configurable: true });
    const stop = openLiveUpdates({
      onContentUpdate: (...args) => void contents.push(args),
      onTreeUpdate: (tree) => void trees.push(tree),
    });
    try {
      assert.equal(sockets.length, 0, "an airplane-mode launch waits for a network");
      Object.defineProperty(navigator, "onLine", { value: true, configurable: true });
      globalThis.dispatchEvent(new Event("online"));
      assert.equal(sockets.length, 1);
      const push = (message: unknown): void =>
        sockets[0]?.onmessage?.({ data: JSON.stringify(message) });
      push({ type: "ContentUpdate", path: "a.md", lang: "en" });
      push({ type: "TreeUpdate", tree: null });
      push({ type: "TideTable" });
      assert.equal(logged.length, 2);
      assert.deepEqual([contents, trees], [[], []], "a page and a shelf are not replaced by nothing");
      push({ type: "ContentUpdate", path: "a.md", lang: "en", file_type: "markdown", content: "x" });
      push({ type: "TreeUpdate", tree: [chapter] });
      assert.deepEqual(contents, [["a.md", "en", "markdown", "x"]]);
      assert.deepEqual(trees, [[chapter]]);
    } finally {
      stop();
      console.error = realError;
    }
  });
});
