// The system deleted the database: the app says so once, and downloads again.

import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";
import { libraryEvicted } from "./mod.ts";
import { assertOpens, type Device, startDevice } from "./testing/device.ts";
import { bookFiles, withLists } from "./testing/library.ts";
import { installMemoryIndexedDB } from "./testing/memory-idb.ts";

const real = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
let device: Device;
beforeEach(async () => {
  const kept = new Map<string, string>();
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    value: {
      getItem: (key: string) => kept.get(key) ?? null,
      setItem: (key: string, value: string) => void kept.set(key, value),
      removeItem: (key: string) => void kept.delete(key),
    },
  });
  device = await startDevice();
});
afterEach(async () => {
  await device.close();
  if (real) Object.defineProperty(globalThis, "localStorage", real);
  else Reflect.deleteProperty(globalThis, "localStorage");
});

const LIBRARY = withLists("root-1", bookFiles("harbour", { "01.md": { text: "The tide.", audio: "tide" } }));

test("a deleted database is noticed once and filled again", async () => {
  await device.relaunch();
  assert.equal(libraryEvicted.get(), false, "a new device lost nothing");
  await device.fill("root-1", LIBRARY);
  await device.relaunch();
  assert.equal(libraryEvicted.get(), false);

  let told = 0;
  const stop = libraryEvicted.subscribe(() => void told++);
  device.idb = installMemoryIndexedDB();
  await device.relaunch();
  assert.equal(libraryEvicted.get(), true);
  // Offline, and closed again: it has been said.
  await device.relaunch();
  assert.equal(told, 1);
  stop();

  await device.fill("root-1", LIBRARY);
  device.server.cut = true;
  await assertOpens(LIBRARY);
});
