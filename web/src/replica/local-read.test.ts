// Opening what is downloaded waits for no request, whatever the server does.

import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";
import { adoptStoredUpdates } from "./adopt.ts";
import { storedFile } from "./files.ts";
import { downloadLimits } from "../retry-limits.ts";
import { gatedFetch, serverGate } from "../server-gate.ts";
import { loadPolicy, refreshReplicaManifest, replicaContentFetch, resetReplica } from "./mod.ts";
import { REPLICA_FRESH_GRACE_MS, UNREADABLE_HEADER } from "./schema.domain.ts";
import { assertOpens, type Device, startDevice } from "./testing/device.ts";
import { bookFiles, imageFile, withLists } from "./testing/library.ts";

let device: Device;
beforeEach(async () => {
  device = await startDevice();
});
afterEach(() => device.close());

const book = (words: string) =>
  withLists(`root-${words}`, bookFiles("harbour", { "01.md": { text: `The tide, ${words}.`, audio: words } }));
const FIRST = book("early");

test("a server that accepts requests and never answers delays no downloaded chapter", async () => {
  await device.fill("root-early", FIRST);
  device.server.bodies = "stall";
  await device.relaunch();
  device.server.calls.length = 0;
  const started = performance.now();
  await assertOpens(FIRST);
  assert.ok(performance.now() - started < 500);
  assert.deepEqual(device.server.calls, []);
});

test("a chapter whose update is listed but not here opens at once in its stored version", async () => {
  await device.fill("root-early", FIRST);
  device.server.bodies = "fail";
  await device.update("root-late", book("late"));
  device.server.bodies = "stall";
  device.server.calls.length = 0;
  const text = FIRST.find((file) => file.kind === "text");
  assert.ok(text);
  const response = await replicaContentFetch(text.url);
  assert.equal(await response.text(), text.body);
  assert.deepEqual(device.server.calls, []);
});

test("a fresh read whose answer stalls gets the stored version after the grace", async () => {
  await device.fill("root-early", FIRST);
  const late = book("late");
  for (const how of ["stall", "stall-body"] as const) {
    device.server.bodies = "fail";
    await device.update("root-late", late);
    device.server.bodies = how;
    const shelf = FIRST.find((file) => file.path === "/api/books");
    assert.ok(shelf);
    const started = performance.now();
    const response = await replicaContentFetch(shelf.url, { fresh: true });
    assert.equal(await response.text(), shelf.body, how);
    assert.ok(performance.now() - started < REPLICA_FRESH_GRACE_MS + 500, how);
  }
});

test("a chapter that is not here is given up when its body stalls", async () => {
  await device.update("root-early", []);
  device.server.publish("root-early", FIRST);
  device.server.bodies = "stall-body";
  const text = FIRST.find((file) => file.kind === "text");
  assert.ok(text);
  assert.equal((await replicaContentFetch(text.url, { connectMs: 20 })).status, 504);
  assert.equal((await replicaContentFetch("/api/library", { connectMs: 20 })).status, 404);
});

test("a chapter that no manifest lists yet may find out that the server is back", async () => {
  await resetReplica();
  device.server.publish("root-early", FIRST);
  // SAFETY: the replica only calls fetch; closing the device puts it back.
  globalThis.fetch = gatedFetch(globalThis.fetch, serverGate, Date.now) as typeof fetch;
  for (let i = 0; i < 5; i++) serverGate.failed(Date.now());
  assert.equal(serverGate.resting(Date.now()), true);
  const text = FIRST.find((file) => file.kind === "text");
  assert.ok(text);
  assert.equal(await (await replicaContentFetch(text.url)).text(), text.body);
});

test("a device that downloads nothing by itself gets an update with its images when it is read", async () => {
  const drawn = (root: string, words: string, image: string) =>
    withLists(root, [
      ...bookFiles("harbour", { "01.md": { text: `${words} <img src="img/${image}">` } }),
      imageFile("harbour", `img/${image}`, image),
    ]);
  const [before, after] = [drawn("root-1", "Early.", "old.png"), drawn("root-2", "Late.", "new.png")];
  await device.fill("root-1", before);
  loadPolicy("lazy");
  device.server.publish("root-2", after);
  await refreshReplicaManifest();
  const [old, late] = [before, after].map((files) => files.find((file) => file.kind === "text"));
  assert.ok(old && late);
  assert.equal(await (await replicaContentFetch(old.url)).text(), old.body);
  for (let i = 0; i < 100 && !await storedFile("harbour/img/new.png"); i++) {
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  await adoptStoredUpdates();
  device.server.cut = true;
  assert.equal(await (await replicaContentFetch(old.url)).text(), late.body);
  assert.equal(await (await storedFile("harbour/img/new.png"))?.text(), "new.png");
});

test("one reading is enough to fetch an update with its images, however slowly it is stored", async () => {
  const drawn = (root: string, words: string, image: string) =>
    withLists(root, [
      ...bookFiles("harbour", { "01.md": { text: `${words} <img src="img/${image}">` } }),
      imageFile("harbour", `img/${image}`, image),
    ]);
  const [before, after] = [drawn("root-1", "Early.", "old.png"), drawn("root-2", "Late.", "new.png")];
  await device.fill("root-1", before);
  // The download of the first library looks for more once it is through.
  await new Promise((resolve) => setTimeout(resolve, 20));
  loadPolicy("lazy");
  device.server.publish("root-2", after);
  // Only the text is left of the group, so nothing else gives it time.
  device.server.answer = (file) => file.kind === "spoken" || file.kind === "units" ? "fail" : undefined;
  await refreshReplicaManifest();
  for (const file of after) {
    if (file.kind === "spoken" || file.kind === "units") downloadLimits.failed(file.hash, "unanswered", Date.now());
  }
  const text = before.find((file) => file.kind === "text");
  const image = after.find((file) => file.path.includes("new.png"));
  assert.ok(text && image);
  device.server.calls.length = 0;
  await replicaContentFetch(text.url);
  await new Promise((resolve) => setTimeout(resolve, 100));
  assert.ok(device.server.calls.includes(image.url), String(device.server.calls));
});

test("a read that the device's storage leaves unanswered is made again", async () => {
  await device.fill("root-early", FIRST);
  device.server.cut = true;
  const text = FIRST.find((file) => file.kind === "text");
  assert.ok(text);
  let silent = 1;
  device.idb.factory.silentGet = (store) => store === "blobs" && silent-- > 0;
  const response = await replicaContentFetch(text.url, { localMs: 20 });
  assert.equal(await response.text(), text.body);
});

test("storage that never answers is not taken for a chapter that is not here", async () => {
  await device.fill("root-early", FIRST);
  const text = FIRST.find((file) => file.kind === "text");
  assert.ok(text);
  device.idb.factory.silentGet = (store) => store === "blobs";
  // The server has it.
  assert.equal(await (await replicaContentFetch(text.url, { localMs: 20 })).text(), text.body);
  device.server.cut = true;
  const unread = await replicaContentFetch(text.url, { localMs: 20 });
  assert.equal(unread.status, 504);
  assert.ok(unread.headers.has(UNREADABLE_HEADER));
  device.idb.factory.silentGet = undefined;
  assert.equal(await (await replicaContentFetch(text.url)).text(), text.body);
});
