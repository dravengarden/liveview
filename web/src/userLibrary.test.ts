import { test } from "bun:test";
import assert from "node:assert/strict";
import type { UserLibrary } from "./libraryOrganization.domain.ts";
import { dispatchLibraryUpdate } from "./liveSocket.ts";
import { withDocument } from "./testing/dom.ts";
import { userLibraryClient } from "./userLibrary.ts";

const at = (revision: number, name = `r${revision}`): UserLibrary => ({
  revision,
  directories: [{ id: "a", name, parent: null }],
  placements: {},
});
const json = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

/** A server holding one library. `post` answers a change. */
async function withServer(
  run: (server: {
    /** What it answers; a test may make it something else than a library. */
    current: unknown;
    down: boolean;
    reads: number;
    posted: { revision: number; operations: unknown[]; undo_revision?: number }[];
    post: () => Response;
  }) => Promise<void>,
): Promise<void> {
  await withDocument(async () => {
    const server: Parameters<typeof run>[0] = {
      current: at(1),
      down: false,
      reads: 0,
      posted: [],
      post: () => {
        const { revision } = server.current as UserLibrary;
        return json(server.current = at(revision + 1));
      },
    };
    globalThis.fetch = (async (_url: unknown, init?: RequestInit) => {
      if (init?.method === "POST") {
        server.posted.push(JSON.parse(String(init.body)));
        return server.post();
      }
      server.reads++;
      if (server.down) throw new TypeError("offline");
      return json(server.current);
    }) as typeof fetch;
    await run(server);
  });
}
const settled = (): Promise<void> => new Promise((done) => setTimeout(done, 20));

test("folders are fetched and followed only while something is subscribed", () =>
  withServer(async (server) => {
    const client = userLibraryClient();
    dispatchLibraryUpdate(9);
    await settled();
    assert.equal(server.reads, 0);

    const first = client.library.subscribe(() => undefined);
    const second = client.library.subscribe(() => undefined);
    await settled();
    assert.equal(server.reads, 1);
    assert.equal(client.library.get()?.revision, 1);

    dispatchLibraryUpdate(1);
    await settled();
    assert.equal(server.reads, 1, "already acknowledged");
    server.current = at(2);
    dispatchLibraryUpdate(2);
    await settled();
    assert.equal(client.library.get()?.revision, 2);

    first();
    second();
    dispatchLibraryUpdate(3);
    await settled();
    assert.equal(server.reads, 2);
  }));

test("an outage or an older answer keeps the last acknowledged folders", () =>
  withServer(async (server) => {
    server.current = at(5);
    const client = userLibraryClient();
    const stop = client.library.subscribe(() => undefined);
    await settled();
    const kept = client.library.get();
    server.current = at(4);
    globalThis.dispatchEvent(new Event("focus"));
    await settled();
    assert.equal(client.library.get(), kept);
    server.down = true;
    globalThis.dispatchEvent(new Event("focus"));
    await settled();
    assert.equal(client.library.get(), kept);
    stop();
  }));

test("a change is acknowledged by the server and can be undone once", () =>
  withServer(async (server) => {
    const client = userLibraryClient();
    await assert.rejects(client.change([]), /unavailable/, "nothing is loaded yet");
    const stop = client.library.subscribe(() => undefined);
    await settled();

    const change = client.change([{ op: "delete", id: "a" }]);
    await assert.rejects(client.change([]), /unavailable/, "one change at a time");
    await change;
    assert.deepEqual(server.posted, [{ revision: 1, operations: [{ op: "delete", id: "a" }] }]);
    assert.equal(client.library.get()?.revision, 2);
    assert.equal(client.canUndo.get(), true);

    await client.undo();
    assert.deepEqual(server.posted[1], { revision: 2, operations: [], undo_revision: 1 });
    assert.equal(client.canUndo.get(), false);
    await client.undo();
    assert.equal(server.posted.length, 2);
    stop();
  }));

test("a conflicting change reports the reason and loads the newer folders", () =>
  withServer(async (server) => {
    const client = userLibraryClient();
    const stop = client.library.subscribe(() => undefined);
    await settled();
    await client.change([]);
    assert.equal(client.canUndo.get(), true);

    server.current = at(8, "theirs");
    server.post = () => new Response("changed elsewhere", { status: 409 });
    await assert.rejects(client.change([]), /changed elsewhere/);
    assert.equal(client.library.get()?.directories[0]?.name, "theirs");
    assert.equal(client.canUndo.get(), false, "someone else's change ends the undo");
    stop();
  }));

test("an answer that is not the library neither replaces the folders nor counts as a change", () =>
  withServer(async (server) => {
    const client = userLibraryClient();
    const stop = client.library.subscribe(() => undefined);
    await settled();
    const kept = client.library.get();
    for (
      const answer of [
        { error: "busy" },
        { ...at(9), revision: "9" },
        { ...at(9), directories: [{ id: "a", name: "No parent" }] },
        { ...at(9), placements: null },
      ]
    ) {
      server.current = answer;
      globalThis.dispatchEvent(new Event("focus"));
      await settled();
      assert.equal(client.library.get(), kept);
      server.post = () => json(answer);
      await assert.rejects(client.change([]), /unavailable/);
      assert.equal(client.library.get(), kept);
      assert.equal(client.canUndo.get(), false);
    }
    // Nothing of them is remembered: the next real answer is taken.
    server.current = at(2);
    dispatchLibraryUpdate(2);
    await settled();
    assert.equal(client.library.get()?.revision, 2);
    stop();
  }));

test("what a newer server adds to the library stays in the offline copy", () =>
  withServer(async (server) => {
    const { enableReplica, replicaContentFetch, resetReplica } = await import("./replica/mod.ts");
    const { installMemoryIndexedDB } = await import("./replica/testing/memory-idb.ts");
    const realIdb = Reflect.get(globalThis, "indexedDB") as unknown;
    installMemoryIndexedDB();
    enableReplica();
    await resetReplica();
    try {
      const client = userLibraryClient();
      const stop = client.library.subscribe(() => undefined);
      await settled();
      const newer = { ...at(2), colours: { a: "blue" } };
      server.post = () => json(newer);
      await client.change([]);
      assert.deepEqual(client.library.get(), at(2));
      stop();
      server.down = true;
      assert.deepEqual(await (await replicaContentFetch("/api/library")).json(), newer);
    } finally {
      await resetReplica();
      Reflect.set(globalThis, "indexedDB", realIdb);
    }
  }));
