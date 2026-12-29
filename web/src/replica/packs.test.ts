// A device that lacks much of a book asks for it in one answer, and keeps every
// body that arrived, wherever the answer ends.

import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";
import { getBlob } from "./blobs.ts";
import { fillBatch } from "./fill-batch.ts";
import { pullMissingTextArt, refreshReplicaManifest } from "./mod.ts";
import { type FillStep, fillSteps, type PackRules, type ReplicaWorkerFillItem } from "./packs.domain.ts";
import { type Device, startDevice } from "./testing/device.ts";
import { bookFiles, packOf, type PublishedFile, withLists } from "./testing/library.ts";
import type { ReplicaWorkerOut } from "./worker-messages.ts";

let device: Device;
beforeEach(async () => {
  device = await startDevice();
});
afterEach(() => device.close());

const PACK = "/api/pack/harbour";
const chapters = (count: number): PublishedFile[] =>
  bookFiles("harbour", Object.fromEntries(
    Array.from({ length: count }, (_, i) => [`${i}.md`, { text: `Tide ${i}, señor 潮.`, audio: `voice ${i}` }]),
  )).filter(({ kind }) => /^(text|spoken|units|marks)$/.test(kind));

const itemOf = ({ hash, kind, bytes, url }: PublishedFile): ReplicaWorkerFillItem => ({
  hash, kind, bytes, url, book: "harbour",
});
const stepOf = (files: readonly PublishedFile[]): FillStep => ({ pack: PACK, items: files.map(itemOf) });

const lines = (body: BodyInit): Response =>
  new Response(body, { headers: { "content-type": "application/x-ndjson" } });

/** Sends this much and then loses the connection, in parts of `size` bytes. */
const cutAfter = (pack: Uint8Array<ArrayBuffer>, end: number, size = 7): Response => {
  let at = 0;
  return lines(new ReadableStream({
    pull(controller) {
      if (at >= end) controller.error(new TypeError("the connection was lost"));
      else controller.enqueue(pack.slice(at, at = Math.min(at + size, end)));
    },
  }));
};

async function run(steps: readonly FillStep[]): Promise<ReplicaWorkerOut[]> {
  const said: ReplicaWorkerOut[] = [];
  device.server.calls.length = 0;
  await fillBatch({ type: "fill", steps }, "http://library.test", (message) => said.push(message));
  return said;
}

const stored = async (files: readonly PublishedFile[]): Promise<PublishedFile[]> => {
  const found: PublishedFile[] = [];
  for (const file of files) {
    const data = await getBlob(file.hash);
    if (data === undefined) continue;
    assert.equal(new TextDecoder().decode(data), file.body);
    found.push(file);
  }
  return found;
};

const reported = (said: readonly ReplicaWorkerOut[]): string[] =>
  said.flatMap((message) => "hash" in message ? [message.hash] : []).sort();

test("one answer fills a book, and each body is reported once", async () => {
  const files = chapters(8);
  device.server.publish("root-1", files);
  device.server.pack = (pack) => lines(pack);
  const said = await run([stepOf(files)]);
  assert.deepEqual(device.server.calls, [PACK]);
  assert.equal((await stored(files)).length, files.length);
  assert.deepEqual(reported(said), files.map(({ hash }) => hash).sort());
  assert.deepEqual(said.filter(({ type }) => type === "pack"), [{ type: "pack", pack: PACK }]);
});

test("whatever arrived before the connection broke is kept, at any byte", async () => {
  const files = chapters(1);
  const pack = packOf(files);
  const text = new TextDecoder();
  for (let end = 0; end <= pack.length; end++) {
    await device.close();
    device = await startDevice();
    device.server.publish("root-1", files);
    device.server.pack = () => cutAfter(pack, end);
    // Nothing but the pack answers, so what is stored came from it.
    device.server.answer = () => "fail";
    const said = await run([stepOf(files)]);
    const whole = text.decode(pack.slice(0, end)).split("\n").length - 1;
    assert.equal((await stored(files)).length, whole, `cut after ${end} bytes`);
    assert.equal(said.filter(({ type }) => type === "filled").length, whole);
    assert.deepEqual(said.filter(({ type }) => type === "pack"), [
      { type: "pack", pack: PACK, failure: "unanswered" },
    ]);
    assert.equal(reported(said).length, files.length);
  }
});

test("a pack that ends early without an error leaves nothing out", async () => {
  const files = chapters(2);
  device.server.publish("root-1", files);
  device.server.pack = (pack) => lines(pack.slice(0, pack.length - 20));
  const said = await run([stepOf(files)]);
  assert.equal((await stored(files)).length, files.length);
  assert.equal(device.server.calls.length, 2, "only the last body is asked for by itself");
  assert.equal(said.filter(({ type }) => type === "filled").length, files.length);
});

test("a line that is not what it says is not stored from the pack", async () => {
  const files = chapters(3);
  const [first, second, third] = files;
  assert.ok(first && second && third);
  device.server.publish("root-1", files);
  device.server.pack = () => {
    const [one, two, ...rest] = new TextDecoder().decode(packOf(files)).split("\n");
    assert.ok(one && two);
    // Another body under the digest, and a body that is not of its kind.
    const wrong = one.replace("Tide 0", "Tide 9");
    const other = new TextDecoder().decode(packOf([{ ...second, body: `{"error":"busy"}` }])).trim();
    return lines([wrong, other, "null", ...rest].join("\n"));
  };
  device.server.answer = (file) => file === first || file === second ? "fail" : "serve";
  await run([stepOf(files)]);
  assert.deepEqual(await stored(files), files.slice(2));
  assert.equal(device.server.calls.length, 3, "the two are asked for by themselves");
});

test("a server without packs is asked for each body instead", async () => {
  const files = chapters(3);
  const portal = (): Response => new Response("<!doctype html>", { headers: { "content-type": "text/html" } });
  for (const pack of [undefined, portal]) {
    await device.close();
    device = await startDevice();
    device.server.publish("root-1", files);
    device.server.pack = pack;
    const said = await run([stepOf(files)]);
    assert.equal((await stored(files)).length, files.length);
    assert.deepEqual(said[0], { type: "pack", pack: PACK, failure: "refused" });
  }
  // A library of many books does not try each of them.
  const steps = files.map((file, i): FillStep => ({ pack: `/api/pack/${i}`, items: [itemOf(file)] }));
  await run(steps);
  assert.equal(device.server.calls.filter((url) => url.startsWith("/api/pack")).length, 3);
});

test("a session that ended stops the batch, and no body counts as failed", async () => {
  const files = chapters(2);
  device.server.publish("root-1", files);
  device.server.pack = () => new Response(null, { status: 401, headers: { "x-liveview-auth": "required" } });
  const said = await run([stepOf(files), { items: files.map(itemOf) }]);
  assert.deepEqual(device.server.calls, [PACK]);
  assert.ok(said.every(({ type }) => type === "skipped"));
});

test("a full device stops the transfer", async () => {
  const files = chapters(8);
  device.server.publish("root-1", files);
  let sent = 0;
  device.server.pack = (pack) => {
    let at = 0;
    return lines(new ReadableStream({
      pull(controller) {
        if (at >= pack.length) return controller.close();
        controller.enqueue(pack.slice(at, at += 200));
        sent = at;
      },
    }));
  };
  device.idb.setQuotaBytes(600);
  const said = await run([stepOf(files)]);
  assert.ok(said.some(({ type }) => type === "full"));
  assert.ok(sent < packOf(files).length, "the rest is not read");
  assert.deepEqual(reported(said), files.map(({ hash }) => hash).sort());
  assert.equal(device.server.calls.length, 1);
});

test("without a worker the page asks for no pack", async () => {
  const files = withLists("root-1", chapters(10));
  device.server.publish("root-1", files);
  device.server.pack = (pack) => lines(pack);
  await refreshReplicaManifest();
  await pullMissingTextArt();
  assert.ok(!device.server.calls.some((url) => url.startsWith("/api/pack")));
  assert.equal((await stored(files)).length, files.length);
});

const RULES: PackRules = { listed: () => 24, mayTry: () => true, failedBefore: () => false };
const named = (kind: string, count: number, book?: string): ReplicaWorkerFillItem[] =>
  Array.from({ length: count }, (_, i) => ({
    hash: `${book ?? ""}:${kind}:${i}`, kind, url: "", bytes: 0, ...(book === undefined ? {} : { book }),
  }));
const planned = (items: readonly ReplicaWorkerFillItem[], rules: Partial<PackRules> = {}): (string | undefined)[] =>
  fillSteps(items, { ...RULES, ...rules }).map(({ pack }) => pack);

test("a pack is for more than twenty bodies that make up a good part of the book", () => {
  const book = (count: number): ReplicaWorkerFillItem[] => named("text", count, "a b");
  assert.deepEqual(planned(book(20)), [undefined]);
  assert.deepEqual(planned(book(21)), ["/api/pack/a%20b"]);
  assert.deepEqual(planned(book(21), { listed: () => 84 }), ["/api/pack/a%20b"]);
  assert.deepEqual(planned(book(21), { listed: () => 85 }), [undefined]);
  // New narration alone: the pack still has the marks of the old one.
  assert.deepEqual(planned(named("marks", 90, "a")), [undefined]);
  assert.deepEqual(planned(named("list", 20)), [undefined]);
  assert.deepEqual(planned(named("list", 21)), ["/api/pack"]);
});

test("what failed before, and a pack that has to wait, are asked for one by one", () => {
  const book = named("text", 30, "a");
  assert.deepEqual(planned(book, { mayTry: () => false }), [undefined]);
  assert.deepEqual(planned(book, { failedBefore: (hash) => Number(hash.split(":")[2]) < 10 }), [undefined]);
});

test("the way into the books comes first, large pictures last", () => {
  const missing = [
    ...named("cover", 1, "a"), ...named("text", 30, "a"), ...named("marks", 2, "a"),
    ...named("units", 1, "b"), ...named("text", 1, "b"), ...named("card-backdrop", 1, "a"), ...named("list", 40),
  ];
  assert.deepEqual(
    fillSteps(missing, RULES).map(({ pack, items }) => [pack, [...new Set(items.map(({ kind }) => kind))]]),
    [
      ["/api/pack", ["list"]],
      [undefined, ["text"]],
      ["/api/pack/a", ["text", "marks"]],
      [undefined, ["units"]],
      [undefined, ["card-backdrop"]],
      [undefined, ["cover"]],
    ],
  );
  assert.equal(fillSteps(missing, RULES).flatMap(({ items }) => items).length, missing.length);
});
