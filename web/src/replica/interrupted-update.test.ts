// An update may stop at any point. The library that was there before it opens
// offline all the same, in the app that ran the update and in the one before it.

import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";
import { getBlobRecord } from "./blobs.ts";
import { closeReplicaDb, idbRequest, withTxn } from "./idb.ts";
import { applyDag, parseManifest } from "./manifest.ts";
import { refreshReplicaManifest, replicaAppliedRoot } from "./mod.ts";
import type { BlobRecord, MetaRecord, PathRecord } from "./schema.domain.ts";
import { assertOpens, type Device, download, read, startDevice } from "./testing/device.ts";
import {
  bookFiles,
  type ChapterVersion,
  manifestOf,
  type PublishedFile,
  withLists,
} from "./testing/library.ts";
import { installMemoryIndexedDB } from "./testing/memory-idb.ts";

let device: Device;
beforeEach(async () => {
  device = await startDevice();
});
afterEach(() => device.close());

const harbour = (chapters: Record<string, ChapterVersion>, edition?: string): PublishedFile[] =>
  bookFiles("harbour", chapters, edition);

const FIRST = withLists("root-1", harbour({
  "01.md": { text: "The first tide.", audio: "tide one" },
  "02.md": { text: "The second tide.", audio: "tide two" },
}));

/** Every resource changes: both chapters, their audio, artwork and lists. */
const SECOND = withLists("root-2", harbour({
  "01.md": { text: "The first tide, revised.", audio: "tide one again" },
  "02.md": { text: "The second tide, revised.", audio: "tide two again" },
}, "2"));

const CHAPTERS = ["01.md", "02.md"];

function fileAt(files: readonly PublishedFile[], path: string): PublishedFile {
  const file = files.find((entry) => entry.path === path);
  assert.ok(file, path);
  return file;
}

/** The stored body of the version a path serves: all that the previous app
 *  knows of a path. */
async function openByPath(path: string): Promise<string | undefined> {
  return await withTxn(["paths", "blobs"], "readonly", async (txn) => {
    const rec = await idbRequest(
      txn.objectStore("paths").get(path) as IDBRequest<PathRecord | undefined>,
    );
    const row = rec && await idbRequest(
      txn.objectStore("blobs").get(rec.hash) as IDBRequest<BlobRecord | undefined>,
    );
    return row?.data && new TextDecoder().decode(row.data);
  });
}

async function storedRoot(): Promise<unknown> {
  return await withTxn(["meta"], "readonly", async (txn) =>
    (await idbRequest(txn.objectStore("meta").get("root") as IDBRequest<MetaRecord | undefined>))?.value);
}

async function hashesStored(): Promise<string[]> {
  return await withTxn(["blobs"], "readonly", async (txn) =>
    await idbRequest(txn.objectStore("blobs").index("by-present").getAllKeys(IDBKeyRange.only(1))) as string[]);
}

test("an update whose bodies all fail leaves the whole old library readable offline", async () => {
  await device.fill("root-1", FIRST);
  await assertOpens(FIRST);

  device.server.bodies = "fail";
  await device.update("root-2", SECOND);
  device.server.cut = true;

  await assertOpens(FIRST);
  await device.relaunch();
  await assertOpens(FIRST);
});

test("wherever an update stops, every resource opens and a chapter is of one version", async () => {
  const bodies = SECOND.filter((file) => file.kind !== "audio");
  for (let stored = 0; stored <= bodies.length; stored++) {
    await device.close();
    device = await startDevice();
    await device.fill("root-1", FIRST);
    // The app closes with `stored` new bodies written.
    let left = stored;
    device.server.answer = () => left-- > 0 ? "serve" : "fail";
    await device.update("root-2", SECOND);
    device.server.cut = true;
    await device.relaunch();

    for (const file of SECOND) {
      if (file.kind === "audio") continue;
      // Images are named by their place in the book, not by their address.
      const body = file.kind === "asset"
        ? await openByPath(file.path)
        : await read(fileAt(FIRST, file.path).url);
      assert.ok(
        body === file.body || body === fileAt(FIRST, file.path).body,
        `${stored} bodies stored: ${file.path} does not open`,
      );
    }
    for (const rel of CHAPTERS) {
      const parts = ["", "#spoken", "#units"].map((part) => `harbour/text/en/${rel}${part}`);
      const versions = new Set<string>();
      for (const path of parts) {
        const body = await read(fileAt(FIRST, path).url);
        versions.add(body === fileAt(SECOND, path).body ? "new" : "old");
      }
      assert.equal(versions.size, 1, `${stored} bodies stored: ${rel} mixes two versions`);
    }
  }
});

test("an update that finishes later replaces everything and leaves nothing behind", async () => {
  await device.fill("root-1", FIRST);
  device.server.bodies = "fail";
  await device.update("root-2", SECOND);
  assert.equal(await replicaAppliedRoot(), "root-2", "the manifest is not fetched again");

  await device.relaunch();
  device.server.bodies = "serve";
  await download();
  await device.storeAudio(SECOND);
  device.server.cut = true;
  await assertOpens(SECOND);
  assert.equal(await storedRoot(), "root-2");
  assert.deepEqual((await hashesStored()).toSorted(), SECOND.map((file) => file.hash).toSorted());
});

test("updates that follow each other before the first is stored keep the stored version", async () => {
  await device.fill("root-1", FIRST);
  device.server.bodies = "fail";
  await device.update("root-2", SECOND);
  const third = withLists("root-3", harbour({
    "01.md": { text: "The first tide, once more.", audio: "tide one, once more" },
    "02.md": { text: "The second tide.", audio: "tide two" },
  }));
  await device.update("root-3", third);
  await assertOpens(FIRST);
  device.server.bodies = "serve";
  await download();
  await device.storeAudio(third);
  await assertOpens(third);
});

test("a chapter that moved within its book opens at its old place until the new one is stored", async () => {
  await device.fill("root-1", FIRST);
  const moved = withLists("root-2", harbour({
    "01.md": { text: "The first tide.", audio: "tide one" },
    "03.md": { text: "The second tide, moved.", audio: "tide two" },
  }));
  device.server.answer = (file) => file.path.includes("03.md") ? "fail" : "serve";
  await device.update("root-2", moved);
  device.server.cut = true;
  await device.relaunch();
  const contents = "/api/contents/harbour?rendition=text";
  assert.equal(await read(contents), fileAt(FIRST, contents).body);
  assert.equal(await read("/api/file?path=harbour/02.md&lang=en&rendition=text"), fileAt(FIRST, "harbour/text/en/02.md").body);

  device.server.cut = false;
  device.server.answer = undefined;
  await download();
  assert.equal(await read(contents), fileAt(moved, contents).body);
  const old = await getBlobRecord(fileAt(FIRST, "harbour/text/en/02.md").hash);
  assert.equal(old, undefined, "the old place is given up with the old contents list");
});

test("a book that left the library goes with the next sync", async () => {
  const both = withLists("root-1", [
    ...harbour({ "01.md": { text: "The first tide.", audio: "tide one" } }),
    ...bookFiles("lantern", { "01.md": { text: "A light.", audio: "light" } }),
  ]);
  await device.fill("root-1", both);
  const one = withLists("root-2", harbour({ "01.md": { text: "The first tide.", audio: "tide one" } }));
  await device.update("root-2", one);
  assert.deepEqual((await hashesStored()).toSorted(), one.map((file) => file.hash).toSorted());
});

test("a write that fails half-way through an update changes nothing", async () => {
  await device.fill("root-1", FIRST);
  // The placeholder rows of new bodies are the last thing the update writes.
  const { factory } = device.idb;
  const before = factory.putCounts.get("paths") ?? 0;
  factory.failPut = (store) => store === "paths" && (factory.putCounts.get("paths") ?? 0) >= before + 3;
  device.server.publish("root-2", SECOND);
  await refreshReplicaManifest();
  factory.failPut = undefined;
  assert.equal(await replicaAppliedRoot(), "root-1");
  device.server.cut = true;
  await device.relaunch();
  await assertOpens(FIRST);
});

test("a manifest without content, or with an unreadable entry, is not an empty library", async () => {
  await device.fill("root-1", FIRST);
  device.server.publish("root-2", []);
  await refreshReplicaManifest();
  device.server.publish("root-3", withLists("root-3", []));
  await refreshReplicaManifest();
  assert.throws(() =>
    parseManifest(JSON.stringify({ root: "root-4", resources: [{ path: "harbour/text/en/01.md" }] }))
  );
  device.server.cut = true;
  await assertOpens(FIRST);
  assert.equal(await replicaAppliedRoot(), "root-1");
});

// ── The app before this change and the one after it share the database ──────

/** The database as the previous app writes it after a sync of `files`. */
async function writeWithPreviousApp(
  root: string,
  files: readonly PublishedFile[],
  stored: (file: PublishedFile) => boolean,
): Promise<void> {
  await withTxn(["blobs", "paths", "meta"], "readwrite", async (txn) => {
    for (const file of files) {
      const { path, hash, kind, bytes, url, body } = file;
      txn.objectStore("paths").put({ path, hash, kind, bytes, url });
      const present = stored(file) ? 1 : 0;
      txn.objectStore("blobs").put({
        hash,
        kind,
        bytes,
        pinned: 0,
        mtime: 1,
        present,
        ...(present === 1 && kind !== "audio" ? { data: new TextEncoder().encode(body).buffer } : {}),
      });
    }
    txn.objectStore("meta").put({ key: "protocol_version", value: 1 });
    await idbRequest(txn.objectStore("meta").put({ key: "root", value: root }));
  });
}

test("a library stored by the previous app opens offline, and then updates safely", async () => {
  await writeWithPreviousApp("root-1", FIRST, () => true);
  device.server.cut = true;
  await device.relaunch();
  await assertOpens(FIRST);

  device.server.cut = false;
  device.server.bodies = "fail";
  await device.update("root-2", SECOND);
  await assertOpens(FIRST);
});

test("an update that the previous app left half-way keeps what is stored and completes", async () => {
  // It had deleted the old bodies and stored the text of one chapter.
  const stored = (file: PublishedFile): boolean =>
    file.path.startsWith("harbour/text/en/01.md") && file.kind !== "audio";
  await writeWithPreviousApp("root-2", SECOND, stored);
  device.server.cut = true;
  await device.relaunch();
  await assertOpens(SECOND.filter(stored));

  device.server.cut = false;
  await device.fill("root-2", SECOND);
  device.server.cut = true;
  await device.relaunch();
  await assertOpens(SECOND);
});

test("a version 1 database keeps its bodies through the upgrade and an interrupted update", async () => {
  await closeReplicaDb();
  device.idb = installMemoryIndexedDB();
  await new Promise<void>((resolve, reject) => {
    const request = indexedDB.open("liveview-replica", 1);
    request.onupgradeneeded = () => {
      const db = request.result;
      const blobs = db.createObjectStore("blobs", { keyPath: "hash" });
      blobs.createIndex("by-kind", "kind");
      blobs.createIndex("lru", ["pinned", "mtime"]);
      db.createObjectStore("paths", { keyPath: "path" });
      db.createObjectStore("meta", { keyPath: "key" });
      db.createObjectStore("agg", { keyPath: "kind" });
      db.createObjectStore("apm", { keyPath: "event_id" }).createIndex("by-ts", "ts");
    };
    request.onsuccess = () => resolve();
    request.onerror = () => reject(request.error);
  });
  await writeWithPreviousApp("root-1", FIRST, () => true);
  await device.relaunch();
  device.server.bodies = "fail";
  await device.update("root-2", SECOND);
  device.server.cut = true;
  await device.relaunch();
  await assertOpens(FIRST);
});

test("the previous app opens the whole library in the middle of an update", async () => {
  await device.fill("root-1", FIRST);
  let left = 5;
  device.server.answer = () => left-- > 0 ? "serve" : "fail";
  await device.update("root-2", SECOND);
  for (const file of FIRST) {
    if (file.kind === "audio") continue;
    const body = await openByPath(file.path);
    assert.ok(body === file.body || body === fileAt(SECOND, file.path).body, `previous app: ${file.path}`);
  }
  assert.equal(await storedRoot(), "root-1", "the previous app sees that its library is behind");
});

test("coming back from the previous app starts from what it stored", async () => {
  await device.fill("root-1", FIRST);
  device.server.bodies = "fail";
  await device.update("root-2", SECOND);
  // The previous app completes another update; it knows nothing of `next`.
  const third = withLists("root-3", harbour({
    "01.md": { text: "The first tide.", audio: "tide one" },
    "02.md": { text: "The second tide, rewritten.", audio: "tide two" },
  }));
  await writeWithPreviousApp("root-3", third, () => true);
  await device.relaunch();
  assert.equal(await replicaAppliedRoot(), null, "the manifest is fetched in full");
  device.server.bodies = "serve";
  await device.fill("root-3", third);
  device.server.cut = true;
  await assertOpens(third);
  assert.equal(await storedRoot(), "root-3");
});

test("another tab's finished update is read without the network", async () => {
  await device.fill("root-1", FIRST);
  // The other tab writes the database; this one still holds the old index.
  await writeWithPreviousApp("root-2", SECOND, () => true);
  await withTxn(["blobs"], "readwrite", async (txn) => {
    for (const file of FIRST) txn.objectStore("blobs").delete(file.hash);
    await Promise.resolve();
  });
  device.server.cut = true;
  const path = "harbour/text/en/01.md";
  assert.equal(await read(fileAt(FIRST, path).url), fileAt(SECOND, path).body);
});

test("a manifest is applied as published when nothing was stored", async () => {
  await applyDag(manifestOf("root-1", FIRST));
  await applyDag(manifestOf("root-2", SECOND));
  device.server.publish("root-2", SECOND);
  assert.equal(await storedRoot(), "root-2");
  await download();
  await assertOpens(SECOND.filter((file) => file.kind !== "audio"));
});
