// Queued reading progress and settings outlive every answer except the one that
// says that the server has dealt with them.

import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";
import { startReplica } from "./boot.ts";
import { closeReplicaDb, idbRequest, withTxn } from "./replica/idb.ts";
import { disableReplica, enableReplica } from "./replica/policy.ts";
import type { MetaRecord } from "./replica/schema.domain.ts";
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

const LS_KEY = "lv.syncq.v1";
const accepted = (): Response => new Response(null, { status: 204 });
const copies = (): Map<string, unknown> => new Map(JSON.parse(localStorage.getItem(LS_KEY) ?? "[]"));

async function row(key: string): Promise<unknown> {
  return await withTxn(["meta"], "readonly", async (txn) =>
    (await idbRequest(txn.objectStore("meta").get(`syncq:${key}`) as IDBRequest<MetaRecord | undefined>))?.value);
}

/** What another tab writes to the database. */
async function otherTabStores(key: string, value: string, ts: number): Promise<void> {
  await withTxn(["meta"], "readwrite", async (txn) => {
    await idbRequest(txn.objectStore("meta").put({ key: `syncq:${key}`, value: { value, ts } }));
  });
}

test("nothing is sent before the database told what it has", () =>
  inBrowser(async (respond, sent) => {
    respond(accepted);
    await otherTabStores("progress:harbour/01.md", "0.9", 2_000);
    localStorage.setItem(LS_KEY, JSON.stringify([["progress:harbour/01.md", { value: "0.1", ts: 1_000 }]]));
    const queue = await import("./syncQueue.ts");
    queue.closeSyncQueue();
    serverGate.answered();
    queue.startSyncQueue();
    await settled();
    assert.deepEqual(sent, []);
    await queue.restoreQueueFromDatabase();
    await settled();
    assert.deepEqual(sent.map(({ body }) => body), [{ path: "harbour/01.md", scroll: 0.9, ts: 2_000 }]);
  }));

test("a database that never tells holds the queue back for a while only", (t) =>
  inBrowser(async (respond, sent) => {
    respond(accepted);
    localStorage.setItem(LS_KEY, JSON.stringify([["setting:theme", { value: "dark", ts: 1_000 }]]));
    const queue = await import("./syncQueue.ts");
    queue.closeSyncQueue();
    serverGate.answered();
    t.mock.timers.enable({ apis: ["setTimeout"] });
    queue.startSyncQueue();
    t.mock.timers.tick(queue.DATABASE_WAIT_MS);
    t.mock.timers.reset();
    await settled();
    assert.equal(sent.length, 1);
    queue.closeSyncQueue();
  }));

test("an older edit never replaces a newer one in the database", () =>
  inBrowser(async () => {
    const queue = await launch();
    await otherTabStores("setting:theme", "light", 2_000);
    queue.enqueueMutation("setting", "theme", "dark", 1_000);
    await settled();
    assert.deepEqual(await row("setting:theme"), { value: "light", ts: 2_000 });
    // Nor when the queue is restored.
    await queue.restoreQueueFromDatabase();
    assert.equal(queue.pendingSettingValue("theme"), "light");
    assert.deepEqual(await row("setting:theme"), { value: "light", ts: 2_000 });
  }));

test("an acknowledgement removes no other edit, not even one of the same millisecond", () =>
  inBrowser(async (respond) => {
    for (const ts of [1_000, 2_000]) {
      const queue = await launch();
      queue.enqueueMutation("setting", "theme", "dark", 1_000);
      await settled();
      await otherTabStores("setting:theme", "light", ts);
      localStorage.setItem(LS_KEY, JSON.stringify([["setting:theme", { value: "light", ts }]]));
      respond(accepted);
      await queue.flushSyncQueue();
      await settled();
      assert.deepEqual(await row("setting:theme"), { value: "light", ts });
      assert.deepEqual(copies().get("setting:theme"), { value: "light", ts });
      respond(() => new Response(null, { status: 500 }));
      installMemoryIndexedDB();
      await closeReplicaDb();
      localStorage.removeItem(LS_KEY);
    }
  }));

test("of two edits in one millisecond the later one stays", () =>
  inBrowser(async () => {
    const queue = await launch();
    queue.enqueueMutation("setting", "theme", "light", 1_000);
    queue.enqueueMutation("setting", "theme", "dark", 1_000);
    await settled();
    assert.equal(queue.pendingSettingValue("theme"), "dark");
    assert.equal((await launch()).pendingSettingValue("theme"), "dark");
  }));

test("one tab leaves the edits of another in localStorage", () =>
  inBrowser(async (respond) => {
    // Neither has a database that works.
    Reflect.deleteProperty(globalThis, "indexedDB");
    const queue = await launch();
    localStorage.setItem(LS_KEY, JSON.stringify([
      ["progress:harbour/01.md", { value: "0.4", ts: 1_000 }],
      ["setting:theme", { value: "light", ts: 3_000 }],
    ]));
    queue.enqueueMutation("setting", "rate", "1.5", 2_000);
    queue.enqueueMutation("setting", "theme", "dark", 2_000);
    await settled();
    assert.deepEqual([...copies().keys()].toSorted(), ["progress:harbour/01.md", "setting:rate", "setting:theme"]);
    assert.deepEqual(copies().get("setting:theme"), { value: "light", ts: 3_000 });

    respond(accepted);
    await queue.flushSyncQueue();
    assert.deepEqual([...copies().keys()].toSorted(), ["progress:harbour/01.md", "setting:theme"]);
  }));

test("a replica that comes into use late gives the queue what it has", () =>
  inBrowser(async () => {
    await otherTabStores("setting:theme", "dark", 1_000);
    const queue = await import("./syncQueue.ts");
    queue.closeSyncQueue();
    serverGate.answered();
    queue.startSyncQueue();
    let open = (): void => undefined;
    const late = new Promise<void>((resolve) => {
      open = resolve;
    });
    await startReplica(() => late, {
      enable: enableReplica,
      disable: disableReplica,
      ready: queue.restoreQueueFromDatabase,
    }, 5);
    queue.enqueueMutation("setting", "rate", "1.5", 2_000);
    await settled();
    assert.equal(queue.pendingSettingValue("theme"), null);
    open();
    await settled();
    assert.equal(queue.pendingSettingValue("theme"), "dark");
    assert.deepEqual(await row("setting:rate"), { value: "1.5", ts: 2_000 });
  }));

test("a queue that is closed sends nothing more, not even the rest of a pass", () =>
  inBrowser(async (_respond, sent) => {
    const queue = await launch();
    const answers: (() => void)[] = [];
    const slow = (_input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
      sent.push({ url: "", body: JSON.parse(String(init?.body)) });
      return new Promise((resolve) => answers.push(() => resolve(accepted())));
    };
    // SAFETY: the queue only calls fetch.
    globalThis.fetch = slow as typeof fetch;
    queue.enqueueMutation("setting", "voice", "ada", 1_000);
    queue.enqueueMutation("setting", "theme", "dark", 1_000);
    queue.enqueueMutation("setting", "rate", "1.5", 1_000);
    // The next pass has two to send, and is closed at the first.
    answers[0]?.();
    await settled();
    assert.equal(sent.length, 2);
    queue.closeSyncQueue();
    answers[1]?.();
    await settled();
    window.dispatchEvent(new Event("online"));
    await settled();
    assert.equal(sent.length, 2);

    // Opened again, it does not wait for what the closed one left.
    await launch();
    assert.equal(sent.length, 3);
  }));

test("an edit made during a pass is sent instead of the one it replaces", () =>
  inBrowser(async (_respond, sent) => {
    const queue = await launch();
    const answers: (() => void)[] = [];
    const slow = (_input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
      sent.push({ url: "", body: JSON.parse(String(init?.body)) });
      return new Promise((resolve) => answers.push(() => resolve(accepted())));
    };
    // SAFETY: the queue only calls fetch.
    globalThis.fetch = slow as typeof fetch;
    queue.enqueueMutation("setting", "theme", "dark", 1_000);
    queue.enqueueMutation("setting", "rate", "1.5", 1_000);
    // Both are in the pass that starts when the first is answered.
    answers[0]?.();
    queue.enqueueMutation("setting", "voice", "ada", 1_000);
    await settled();
    queue.enqueueMutation("setting", "voice", "bea", 2_000);
    for (let i = 1; i < 6; i++) {
      answers[i]?.();
      await settled();
    }
    assert.deepEqual(
      sent.map(({ body }) => (body as { value: string }).value),
      ["dark", "1.5", "bea"],
    );
  }));
