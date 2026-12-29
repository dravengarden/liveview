// Queued reading progress and settings outlive every answer except the one that
// says that the server has dealt with them.

import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";
import { closeReplicaDb } from "./replica/idb.ts";
import { enableReplica } from "./replica/policy.ts";
import { installMemoryIndexedDB } from "./replica/testing/memory-idb.ts";
import { serverGate } from "./server-gate.ts";
import { withDocument } from "./testing/dom.ts";

type Queue = typeof import("./syncQueue.ts");

/** Everything the queue started has finished. */
const settled = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 5));

/** The queue as a newly started app finds it. */
async function launch(): Promise<Queue> {
  const queue = await import("./syncQueue.ts");
  queue.closeSyncQueue();
  serverGate.answered();
  queue.startSyncQueue();
  await queue.restoreQueueFromDatabase();
  await settled();
  return queue;
}

beforeEach(() => {
  enableReplica();
  installMemoryIndexedDB();
});
afterEach(async () => {
  serverGate.answered();
  await closeReplicaDb();
});

interface Sent {
  readonly url: string;
  readonly body: unknown;
}

const inBrowser = (run: (answer: (next: () => Response) => void, sent: Sent[]) => Promise<void>) =>
  withDocument(async () => {
    const real = globalThis.fetch;
    const sent: Sent[] = [];
    let reply = (): Response => {
      throw new TypeError("network is down");
    };
    const server = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
      sent.push({ url: String(input), body: JSON.parse(String(init?.body)) });
      return reply();
    };
    // SAFETY: the queue only calls fetch.
    globalThis.fetch = server as typeof fetch;
    try {
      await run((next) => {
        reply = next;
      }, sent);
    } finally {
      globalThis.fetch = real;
    }
  });

const redirected = (): Response => {
  const response = new Response(null, { status: 204 });
  Object.defineProperty(response, "redirected", { value: true });
  return response;
};

const ANSWERS: Readonly<Record<string, () => Response>> = {
  "401": () => new Response(null, { status: 401 }),
  "401 for want of a session": () =>
    new Response(null, { status: 401, headers: { "x-liveview-auth": "required" } }),
  "403": () => new Response(null, { status: 403 }),
  "404": () => new Response(null, { status: 404 }),
  "429": () => new Response(null, { status: 429 }),
  "500": () => new Response(null, { status: 500 }),
  "a page behind a redirect": redirected,
  "a portal's page": () =>
    new Response("<!doctype html>", { status: 200, headers: { "content-type": "text/html" } }),
};

test("queued progress survives every refusal and a restart, and is delivered later", async () => {
  for (const [name, answer] of Object.entries(ANSWERS)) {
    await inBrowser(async (respond, sent) => {
      respond(answer);
      const queue = await launch();
      queue.enqueueMutation("progress", "harbour/01.md", "0.5", 1_000);
      await queue.flushSyncQueue();
      await settled();
      assert.ok(sent.length > 0, name);
      assert.ok(queue.hasPendingMutation("progress", "harbour/01.md"), name);

      respond(() => new Response(null, { status: 204 }));
      const next = await launch();
      assert.deepEqual(sent.at(-1), {
        url: "/api/progress",
        body: { path: "harbour/01.md", scroll: 0.5, ts: 1_000 },
      }, name);
      assert.equal(next.hasPendingMutation("progress", "harbour/01.md"), false, name);
    });
  }
});

test("the queue survives the loss of localStorage, and of the database", () =>
  inBrowser(async () => {
    const queue = await launch();
    queue.enqueueMutation("setting", "theme", "dark", 1_000);
    await settled();
    localStorage.removeItem("lv.syncq.v1");
    const second = await launch();
    assert.equal(second.pendingSettingValue("theme"), "dark");
    assert.match(localStorage.getItem("lv.syncq.v1") ?? "", /dark/);

    await closeReplicaDb();
    installMemoryIndexedDB();
    const third = await launch();
    assert.equal(third.pendingSettingValue("theme"), "dark");
  }));

test("the newer of two stored copies wins", () =>
  inBrowser(async () => {
    const queue = await launch();
    queue.enqueueMutation("setting", "theme", "dark", 1_000);
    await settled();
    localStorage.setItem("lv.syncq.v1", JSON.stringify([["setting:theme", { value: "light", ts: 2_000 }]]));
    assert.equal((await launch()).pendingSettingValue("theme"), "light");
    localStorage.setItem("lv.syncq.v1", JSON.stringify([["setting:theme", { value: "dark", ts: 1_000 }]]));
    assert.equal((await launch()).pendingSettingValue("theme"), "light");
  }));

test("a refused key waits its turn, also after a newer edit; other keys go out", () =>
  inBrowser(async (respond, sent) => {
    respond(() => new Response(null, { status: 404 }));
    const queue = await launch();
    queue.enqueueMutation("progress", "gone.md", "0.1", 1_000);
    await settled();
    const asked = sent.length;
    queue.enqueueMutation("progress", "gone.md", "0.2", 2_000);
    await queue.flushSyncQueue();
    await settled();
    assert.equal(sent.length, asked);

    respond(() => new Response(null, { status: 204 }));
    queue.enqueueMutation("progress", "harbour/02.md", "0.3", 3_000);
    await settled();
    assert.equal(queue.hasPendingMutation("progress", "harbour/02.md"), false);
    assert.ok(queue.hasPendingMutation("progress", "gone.md"));
  }));

test("a resting server is not asked for queued writes", () =>
  inBrowser(async (respond, sent) => {
    respond(() => new Response(null, { status: 204 }));
    const queue = await launch();
    serverGate.failed(Date.now(), 60_000);
    queue.enqueueMutation("progress", "harbour/01.md", "0.5", 1_000);
    await queue.flushSyncQueue();
    assert.equal(sent.length, 0);
    assert.ok(queue.hasPendingMutation("progress", "harbour/01.md"));
  }));
