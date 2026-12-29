// While an update is taken over, a reader opens chapters. IndexedDB lets no read
// start in a store that a transaction writes, so what an update writes comes in
// short steps, and the library is whole after each of them.

import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";
import { blobWriter, getBlobRecord } from "./blobs.ts";
import { idbRequest, withTxn } from "./idb.ts";
import { hydratePathIndex, rereadStaleIndex } from "./manifest.ts";
import { refreshReplicaManifest, replicaAppliedRoot } from "./mod.ts";
import { indexedRoot } from "./path-index.ts";
import type { BlobRecord, PathRecord } from "./schema.domain.ts";
import { type Device, download, read, startDevice } from "./testing/device.ts";
import { bookFiles, type ChapterVersion, imageFile, type PublishedFile, withLists } from "./testing/library.ts";

let device: Device;
// Every download that fails is logged, and here most of them fail.
const { warn } = console;
beforeEach(async () => {
  console.warn = () => undefined;
  device = await startDevice();
});
afterEach(async () => {
  await device.close();
  console.warn = warn;
});

const numbered = (count: number, words: string): Record<string, ChapterVersion> =>
  Object.fromEntries(Array.from({ length: count }, (_, at) => [
    `${String(at).padStart(3, "0")}.md`,
    { text: `${words}, page ${at}.`, audio: `${words} ${at}` },
  ]));

/** The most requests one transaction may make while a chapter read waits for it. */
const SHORT = 250;

test("no step of an update of a large library keeps a chapter read waiting", async () => {
  const library = (root: string, words: string): PublishedFile[] =>
    withLists(root, [...bookFiles("harbour", numbered(150, words), root), ...bookFiles("island", numbered(150, "Sand"))]);
  await device.fill("root-1", library("root-1", "Tide"));
  const { transactions } = device.idb.factory;
  transactions.length = 0;
  await device.relaunch();
  await device.fill("root-2", library("root-2", "Ebb"));
  assert.equal(await replicaAppliedRoot(), "root-2");
  const long = transactions.filter(({ stores, requests }) => stores.includes("blobs") && requests > SHORT);
  assert.deepEqual(long, []);
  // Starting reads the paths by the page, not one by one.
  const paths = transactions.filter(({ stores, mode, requests }) =>
    stores.includes("paths") && mode === "readonly" && requests > 20);
  assert.deepEqual(paths, []);
});

const FIRST = withLists("root-1", [
  ...bookFiles("harbour", {
    "01.md": { text: `One. <img src="img/a.png">`, audio: "one" },
    "02.md": { text: "Two.", audio: "two" },
    "03.md": { text: "Three." },
  }),
  imageFile("harbour", "img/a.png", "first picture"),
]);
/** A changed chapter with another image, a chapter that moved, a new book, and new
 *  lists; the old audio and everything else goes. */
const SECOND = withLists("root-2", [
  ...bookFiles("harbour", {
    "01.md": { text: `One, again. <img src="img/b.png">`, audio: "one again" },
    "03.md": { text: "Three." },
    "04.md": { text: "Two, moved.", audio: "two" },
  }, "2"),
  imageFile("harbour", "img/b.png", "second picture"),
  ...bookFiles("island", { "01.md": { text: "Sand." } }),
]);

const stored = async (path: string): Promise<{ rec: PathRecord; body: string | undefined } | undefined> =>
  await withTxn(["paths", "blobs"], "readonly", async (txn) => {
    const rec = await idbRequest(txn.objectStore("paths").get(path) as IDBRequest<PathRecord | undefined>);
    const row = rec && await idbRequest(txn.objectStore("blobs").get(rec.hash) as IDBRequest<BlobRecord | undefined>);
    return rec && { rec, body: row?.data && new TextDecoder().decode(row.data) };
  });

/** What the first library could open still opens: by the place the stored lists
 *  give it, in one version, and with its image. */
async function assertWhole(when: string): Promise<void> {
  const lists = "/api/contents/harbour?rendition=text";
  const shown = await read(lists);
  assert.equal(typeof shown, "string", `${when}: no contents`);
  const chapters = JSON.parse(String(shown)) as { path: string }[];
  assert.ok(chapters.length >= 3, when);
  for (const { path } of chapters) {
    const parts = await Promise.all(["", "#spoken", "#units"].map((part) => stored(path + part)));
    const [text, spoken, units] = parts.map((part) => part?.body);
    const words = text && (JSON.parse(text) as { content: string }).content;
    assert.ok(words, `${when}: ${path} does not open`);
    assert.ok(spoken?.includes(JSON.stringify(words)), `${when}: ${path} has another transcript`);
    assert.ok(units?.includes(JSON.stringify(words)), `${when}: ${path} has other units`);
    const image = /img\/\w\.png/.exec(words)?.[0];
    if (image) assert.ok((await stored(`harbour/text/en/${image}#asset`))?.body, `${when}: ${path} has no ${image}`);
  }
}

test("an app that closes between any two writes of an update keeps a whole library", async () => {
  for (const bodies of ["fail", "serve"] as const) {
    for (let writes = 0;; writes++) {
      await device.close();
      device = await startDevice();
      await device.fill("root-1", FIRST);
      const { factory } = device.idb;
      let left = writes;
      // From here on nothing is written: the app is gone.
      factory.failPut = () => left-- <= 0;
      device.server.bodies = bodies;
      await device.update("root-2", SECOND).catch(() => undefined);
      const through = left > 0;
      factory.failPut = undefined;
      device.server.cut = true;
      await device.relaunch();
      const when = `${writes} writes, bodies ${bodies}`;
      await assertWhole(when);
      await download().catch(() => undefined);
      await assertWhole(`${when}, started again`);

      device.server.cut = false;
      device.server.bodies = "serve";
      await device.fill("root-2", SECOND);
      assert.equal(await replicaAppliedRoot(), "root-2", when);
      for (const file of SECOND) {
        const now = await stored(file.path);
        assert.equal(now?.rec.hash, file.hash, `${when}: ${file.path} is not up to date`);
        if (file.kind !== "audio") assert.equal(now?.body, file.body, `${when}: ${file.path}`);
      }
      // What nobody names any more goes with the next manifest at the latest.
      await device.fill("root-3", withLists("root-3", SECOND.filter((file) => file.kind !== "list")));
      const gone = FIRST.find((file) => file.path === "harbour/text/en/01.md");
      assert.equal(await getBlobRecord(gone?.hash ?? ""), undefined, `${when}: the old text stays`);
      if (through) break;
    }
  }
});

test("a library that another tab changes under an update ends as the server lists it", async () => {
  await device.fill("root-1", FIRST);
  const { factory } = device.idb;
  let writes = 0;
  factory.failPut = (store) => {
    // The other tab takes over the same chapter in the middle of this update.
    if (store === "paths" && ++writes === 2) {
      const row = factory.dbs.get("liveview-replica")?.objectStores.get("paths");
      const key = JSON.stringify("harbour/text/en/01.md");
      const rec = row?.get(key)?.value as PathRecord | undefined;
      if (rec) row?.set(key, { key: rec.path, value: { ...rec, madeFor: "another tab" } });
    }
    return false;
  };
  device.server.publish("root-2", SECOND);
  await refreshReplicaManifest();
  factory.failPut = undefined;
  await device.fill("root-2", SECOND);
  assert.equal((await stored("harbour/text/en/01.md"))?.rec.hash, SECOND.find((file) => file.path === "harbour/text/en/01.md")?.hash);
  await assertWhole("after both");
});

test("while an update is written, another tab goes on with what it knows", async () => {
  await device.fill("root-1", FIRST);
  await withTxn(["meta"], "readwrite", (txn) =>
    idbRequest(txn.objectStore("meta").put({ key: "root:pending", value: { from: "root-1", root: "" } })));
  assert.equal(await rereadStaleIndex(), false);
  assert.equal(indexedRoot(), "root-1");
  // After a start in that state the manifest is due again.
  await hydratePathIndex();
  assert.equal(await replicaAppliedRoot(), "");
  await device.fill("root-2", SECOND);
  assert.equal(await replicaAppliedRoot(), "root-2");
});

const body = (hash: string): BlobRecord => ({
  hash,
  kind: "text",
  bytes: 3,
  mtime: 0,
  present: 1,
  pinned: 0,
  data: new Uint8Array([1, 2, 3]).buffer,
});

test("downloads are stored by one transaction at a time, and one that fails takes no other with it", async () => {
  await device.fill("root-1", FIRST);
  const { factory } = device.idb;
  factory.transactions.length = 0;
  const write = blobWriter();
  await Promise.all(Array.from({ length: 40 }, (_, at) => write(body(`row-${at}`))));
  const writes = factory.transactions.filter(({ stores, mode }) => stores.includes("blobs") && mode === "readwrite");
  assert.ok(writes.length <= 7, `${writes.length} transactions`);

  let tries = 0;
  factory.failPut = (store) => store === "blobs" && ++tries <= 2;
  const results = await Promise.allSettled(["a", "b", "c"].map((name) => write(body(name))));
  factory.failPut = undefined;
  assert.equal(results.filter(({ status }) => status === "fulfilled").length, 2);
  assert.ok((await getBlobRecord("c"))?.data);
});
