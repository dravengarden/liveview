// A downloaded library opens with no network, right after the app starts, after
// an update of the library, and when the server refuses the session.

import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";
import { listsFile, storedFile } from "./files.ts";
import { replicaContentFetch } from "./mod.ts";
import { assertOpens, type Device, startDevice } from "./testing/device.ts";
import { bookFiles, type PublishedFile, withLists } from "./testing/library.ts";

let device: Device;
beforeEach(async () => {
  device = await startDevice();
});
afterEach(() => device.close());

const library = (root: string, words: string): PublishedFile[] =>
  withLists(root, [
    ...bookFiles("harbour", { "01.md": { text: `The first tide, ${words}.`, audio: `tide ${words}` } }, words),
    ...bookFiles("lantern", { "part/01.md": { text: "The lamp.", audio: "lamp" } }),
  ]);
const FIRST = library("root-1", "early");
const SECOND = library("root-2", "late");

test("the shelf, the contents and every chapter open after a start without a network", async () => {
  await device.fill("root-1", FIRST);
  device.server.cut = true;
  await device.relaunch();
  device.server.calls.length = 0;
  await assertOpens(FIRST);
  assert.deepEqual(device.server.calls, []);
});

test("the updated library opens after a start without a network", async () => {
  await device.fill("root-1", FIRST);
  await device.fill("root-2", SECOND);
  device.server.cut = true;
  await device.relaunch();
  await assertOpens(SECOND);
});

for (const status of [401, 503]) {
  test(`the library opens while the server refuses the session with ${status}`, async () => {
    await device.fill("root-1", FIRST);
    device.server.answer = () =>
      new Response(null, { status, headers: { "x-liveview-auth": "required" } });
    await device.relaunch();
    await assertOpens(FIRST);
  });
}

test("a chapter's images come from this device, with their type", async () => {
  await device.fill("root-1", FIRST);
  device.server.cut = true;
  await device.relaunch();
  assert.equal(listsFile("harbour/img/map.svg"), true);
  const image = await storedFile("harbour/img/map.svg", { lang: "en", rendition: "text" });
  assert.equal(image?.type, "image/svg+xml");
  assert.equal(await image?.text(), "<svg><!-- harbour early --></svg>");
  assert.equal(listsFile("harbour/img/none.svg"), false);
  assert.equal(await storedFile("harbour/img/none.svg"), undefined);
});

test("an image of the shown edition is preferred to another edition's", async () => {
  const base = FIRST.find((file) => file.path === "harbour/text/en/img/map.svg#asset");
  const other = SECOND.find((file) => file.path === "harbour/text/en/img/map.svg#asset");
  assert.ok(base && other);
  const localized = { ...other, path: "harbour/text/fr/img/map.svg#asset" };
  await device.fill("root-1", [...FIRST, localized]);
  const shown = async (lang: string): Promise<string | undefined> =>
    await (await storedFile("harbour/img/map.svg", { lang, rendition: "text" }))?.text();
  assert.equal(await shown("fr"), other.body);
  assert.equal(await shown("en"), base.body);
  assert.notEqual(await shown("de"), undefined);
});

test("a page that is not the content is never stored", async () => {
  for (const answer of ["html", "garbage"] as const) {
    device.server.bodies = answer;
    await device.update("root-1", FIRST);
    device.server.cut = true;
    for (const file of FIRST) {
      if (file.kind === "audio") continue;
      assert.notEqual((await replicaContentFetch(file.url)).status, 200, `${answer}: ${file.path}`);
    }
    device.server.cut = false;
  }
  device.server.bodies = "serve";
  await device.fill("root-1", FIRST);
  await assertOpens(FIRST);
});
