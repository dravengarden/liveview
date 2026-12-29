// When the device asks for the bodies it lacks: as soon as it knows what they
// are, and seldom when it does not get them.

import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";
import { startLibraryAudioSync } from "../audio/library-sync.ts";
import { downloadLimits, REFUSALS_PER_DAY } from "../retry-limits.ts";
import { GATE_FAILURES, gatedFetch, serverGate } from "../server-gate.ts";
import { pullMissingTextArt, refreshReplicaManifest, retryFill } from "./mod.ts";
import { assertOpens, type Device, startDevice } from "./testing/device.ts";
import { bookFiles, type PublishedFile, withLists } from "./testing/library.ts";

let device: Device;
beforeEach(async () => {
  device = await startDevice();
});
afterEach(() => device.close());

const chapters = Object.fromEntries(
  Array.from({ length: 12 }, (_, i) => [`${i}.md`, { text: `Tide ${i}.` }]),
);
const LIBRARY = withLists("root-1", bookFiles("harbour", chapters));

const until = async (done: () => boolean): Promise<void> => {
  for (let i = 0; i < 400 && !done(); i++) await new Promise((resolve) => setTimeout(resolve, 5));
  assert.ok(done(), "timed out");
};

const bodiesAsked = (): string[] =>
  device.server.calls.filter((url) => url !== "/api/root" && url !== "/api/dag");

test("the first manifest of a new device starts the downloads at once", async () => {
  Reflect.set(globalThis, "__TAURI_INTERNALS__", {});
  device.server.publish("root-1", LIBRARY);
  // Nothing is known when the app starts, and the network comes later.
  device.server.cut = true;
  const stop = startLibraryAudioSync();
  try {
    await new Promise((resolve) => setTimeout(resolve, 20));
    device.server.cut = false;
    serverGate.answered();
    await refreshReplicaManifest();
    await until(() => LIBRARY.every((file) => bodiesAsked().some((url) => matches(url, file))));
    // The last answers are still being stored.
    await pullMissingTextArt();
  } finally {
    stop();
    Reflect.deleteProperty(globalThis, "__TAURI_INTERNALS__");
  }
  device.server.cut = true;
  await assertOpens(LIBRARY);
});

const matches = (asked: string, file: PublishedFile): boolean =>
  asked === decodeURIComponent(file.url) || asked === `/api/blob/${file.hash}`;

test("a refused body is not asked for again until its wait is over", async () => {
  const refused = LIBRARY.find((file) => file.kind === "text");
  assert.ok(refused);
  device.server.answer = (file) =>
    file.path === refused.path ? new Response(null, { status: 404 }) : undefined;
  device.server.publish("root-1", LIBRARY);
  await refreshReplicaManifest();
  const asked = (): number => bodiesAsked().filter((url) => matches(url, refused)).length;
  for (let i = 0; i < 5; i++) await pullMissingTextArt();
  assert.equal(asked(), 1);
  assert.ok((downloadLimits.retryAt(refused.hash) ?? 0) > Date.now());
  assert.ok(REFUSALS_PER_DAY > asked());

  // The reader asks: at once.
  device.server.answer = undefined;
  retryFill();
  await until(() => asked() === 2);
});

test("a server that fails every request is left alone after a few", async () => {
  device.server.publish("root-1", LIBRARY);
  await refreshReplicaManifest();
  device.server.calls.length = 0;
  device.server.bodies = "fail";
  // As the app installs it; closing the device puts the plain one back.
  // SAFETY: the replica only calls fetch.
  globalThis.fetch = gatedFetch(globalThis.fetch, serverGate, Date.now) as typeof fetch;
  for (let i = 0; i < 5; i++) await pullMissingTextArt();
  const first = bodiesAsked().length;
  assert.ok(first >= GATE_FAILURES && first < LIBRARY.length, String(first));
  assert.equal(serverGate.resting(Date.now()), true);
  await pullMissingTextArt();
  assert.equal(bodiesAsked().length, first);
});
