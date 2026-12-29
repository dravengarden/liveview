// Opening what is downloaded waits for no request, whatever the server does.

import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";
import { replicaContentFetch } from "./mod.ts";
import { assertOpens, type Device, startDevice } from "./testing/device.ts";
import { bookFiles, withLists } from "./testing/library.ts";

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
