import assert from "node:assert/strict";
import { test } from "node:test";
import { blake3 } from "@noble/hashes/blake3.js";
import { bytesToHex } from "@noble/hashes/utils.js";
import { fetchServerRoot, replicaContentFetch } from "./resolve.ts";
import { storedDocument } from "./document.ts";
import { applyDag, parseManifest } from "./manifest.ts";
import { getBlob, putBlob } from "./blobs.ts";
import { startDevice } from "./testing/device.ts";
import { adoptStoredUpdates } from "./adopt.ts";
import { pathRecord } from "./path-index.ts";
import { isBodyOf } from "./body-check.ts";

const path = "bay/text/en/a.md";
const object = (body: string, kind: string) => {
  const data = new TextEncoder().encode(body).buffer;
  const hash = bytesToHex(blake3(new Uint8Array(data)));
  const bytes = data.byteLength;
  const url = `/api/blob/${hash}${kind === "document" ? "?body=2" : ""}`;
  return {
    address: { hash, bytes, url },
    write: () => putBlob({ hash, bytes, kind, data, present: 1, pinned: 0, mtime: 1 }),
  };
};
const edition = (root: string) => {
  const script = object("script " + root, "dependency");
  const css = object("styles", "dependency");
  const legacy = object(JSON.stringify({ content: root }), "text");
  const text = { ...legacy.address, path, kind: "text", url: "/api/file?path=bay/a.md" };
  const resources = [{ ...script.address, name: "client.js" }, { ...css.address, name: "style.css" }];
  const page = object(JSON.stringify({ v: 2, contract: 4, resources, html: root }), "document");
  const dag = (on: boolean) => parseManifest(JSON.stringify({
    root: root + on,
    resources: [on ? { ...page.address, path, kind: "text", v: 2, legacy: text, resources } : text],
  }));
  return { dag, script, css, legacy, page };
};

test("a partial chapter keeps every previous dependency through a restart and rollback", async () => {
  const device = await startDevice();
  device.server.cut = true;
  try {
    const a = edition("before");
    const b = edition("after");
    await applyDag(a.dag(false));
    await a.legacy.write();
    await applyDag(a.dag(true));
    await a.page.write();
    await a.css.write();
    assert.equal(await storedDocument(path), undefined);
    assert.ok(await getBlob(a.legacy.address.hash));
    await a.script.write();
    assert.equal((await storedDocument(path))?.hash, a.page.address.hash);
    await applyDag(b.dag(true));
    await b.page.write();
    await b.legacy.write();
    await adoptStoredUpdates();
    await device.relaunch();
    assert.equal((await storedDocument(path))?.hash, a.page.address.hash);
    assert.equal(pathRecord(path)?.hash, a.legacy.address.hash);
    assert.ok(await getBlob(a.script.address.hash));
    await b.script.write();
    await adoptStoredUpdates();
    assert.equal((await storedDocument(path))?.hash, b.page.address.hash);
    assert.equal(pathRecord(path)?.hash, b.legacy.address.hash);
    assert.equal(await getBlob(a.script.address.hash), undefined);
    await applyDag(b.dag(false));
    await device.relaunch();
    assert.equal(await storedDocument(path), undefined);
    assert.ok(await getBlob(b.legacy.address.hash));
    assert.equal(device.server.calls.length, 0);
  } finally {
    await device.close();
  }
});

test("reject a corrupt executable and a manifest without its fallback", () => {
  const { address } = object("correct", "dependency");
  assert.equal(isBodyOf({ ...address, kind: "dependency" }, new TextEncoder().encode("wrong").buffer), false);
  assert.throws(() => parseManifest(JSON.stringify({
    root: "broken", resources: [{ ...address, path, kind: "text", v: 2 }],
  })));
});

test("cold offline reading defers metadata until connectivity returns", async () => {
  const device = await startDevice();
  const previous = Object.getOwnPropertyDescriptor(globalThis, "navigator");
  try {
    const a = edition("here");
    await applyDag(a.dag(true));
    await Promise.all([a.script.write(), a.page.write(), a.css.write()]);
    await device.relaunch();
    const hint = { onLine: false };
    Object.defineProperty(globalThis, "navigator", { value: hint, configurable: true });
    assert.equal(await fetchServerRoot(), null);
    await replicaContentFetch("/api/tasks", { fresh: true });
    assert.equal((await storedDocument(path))?.hash, a.page.address.hash);
    assert.deepEqual(device.server.calls, []);
    hint.onLine = true;
    await fetchServerRoot();
    assert.deepEqual(device.server.calls, ["/api/root?body=2"]);
  } finally {
    if (previous) Object.defineProperty(globalThis, "navigator", previous);
    else Reflect.deleteProperty(globalThis, "navigator");
    await device.close();
  }
});

test("a small quota keeps both versions of text and their renderer before pictures", async () => {
  const { pullMissingTextArt, storedTextPaths } = await import("./sync.ts");
  const { chapterFiles } = await import("./testing/library.ts");
  const device = await startDevice();
  try {
    const file = (body: string, name: string, kind = "dependency") =>
      ({ ...object(body, kind).address, kind, body, name, path: name });
    const pictures = Array.from({ length: 12 }, (_, i) => file("x".repeat(16000) + i, "image:" + i));
    const renderer = [file("css", "style.css"), file("js", "client.js")];
    const resources = [...pictures, ...renderer].map(({ name, hash, bytes, url }) => ({ name, hash, bytes, url }));
    const page = file(JSON.stringify({ v: 2, contract: 4, html: "Hello", resources }), path, "document");
    const legacy = chapterFiles("bay", "a.md", { text: "Hello" })[0]!;
    const other = chapterFiles("hill", "b.md", { text: "There" })[0]!;
    const dag = parseManifest(JSON.stringify({ root: "small", resources: [
      { ...page, v: 2, kind: "text", legacy, resources }, other,
    ] }));
    device.server.publish("small", [...pictures, ...renderer, page, legacy, other]);
    await applyDag(dag);
    device.idb.setQuotaBytes(8000);
    await pullMissingTextArt();
    device.server.cut = true;
    for (const part of [other, legacy, page, ...renderer]) assert.ok(await getBlob(part.hash), part.path);
    const partial = await storedDocument(path, true);
    assert.ok(partial?.data);
    assert.equal(partial.complete, false);
    assert.ok((await storedTextPaths("readable"))?.has(path));
    assert.equal((await storedTextPaths())?.has(path), false);
    assert.ok((await storedTextPaths())?.has(other.path));
    assert.equal(await getBlob(pictures[0]!.hash), undefined);
  } finally {
    await device.close();
  }
});
