import assert from "node:assert/strict";
import { test } from "node:test";
import {
  createServerGate,
  GATE_FAILURES,
  gatedFetch,
  PROBE_FIRST_MS,
  PROBE_MAX_MS,
  retryAfterMs,
  type ServerGate,
  ServerResting,
} from "./server-gate.ts";

function restingGate(now = 0): ServerGate {
  const gate = createServerGate();
  for (let i = 0; i < GATE_FAILURES; i++) gate.failed(now);
  return gate;
}

test("five failures in a row leave the server alone, four or a success between do not", () => {
  const gate = createServerGate();
  for (let i = 0; i < GATE_FAILURES - 1; i++) gate.failed(0);
  gate.answered();
  for (let i = 0; i < GATE_FAILURES - 1; i++) gate.failed(0);
  assert.equal(gate.resting(0), false);
  gate.failed(0);
  assert.equal(gate.resting(0), true);
  assert.equal(gate.admit(0), false);
});

test("one probe at a time, from half a minute to a quarter of an hour apart", () => {
  const gate = restingGate();
  let now = 0;
  const waits: number[] = [];
  for (let i = 0; i < 8; i++) {
    const at = gate.nextAt(now);
    waits.push(at - now);
    now = at;
    assert.equal(gate.admit(now), true);
    assert.equal(gate.admit(now), false, "a second request beside the probe");
    gate.failed(now);
  }
  assert.deepEqual(waits.slice(0, 3), [PROBE_FIRST_MS, 2 * PROBE_FIRST_MS, 4 * PROBE_FIRST_MS]);
  assert.equal(waits.at(-1), PROBE_MAX_MS);
  now = gate.nextAt(now);
  assert.equal(gate.admit(now), true);
  gate.answered();
  assert.equal(gate.admit(now) && gate.admit(now), true);
});

test("requests from before the rest do not lengthen it", () => {
  const gate = restingGate();
  for (let i = 0; i < 20; i++) gate.failed(1);
  assert.equal(gate.nextAt(1), PROBE_FIRST_MS);
});

test("a waiting reader may probe at once, but not against Retry-After", () => {
  const gate = restingGate();
  gate.expectAnswer(1_000);
  assert.equal(gate.admit(1_000), true);
  gate.failed(1_000, 120_000);
  gate.expectAnswer(2_000);
  assert.equal(gate.admit(2_000), false);
  assert.equal(gate.admit(121_000), true);
});

test("one Retry-After is enough", () => {
  const gate = createServerGate();
  gate.failed(0, 60_000);
  assert.equal(gate.admit(59_999), false);
  assert.equal(gate.admit(60_000), true);
});

test("Retry-After is read as seconds or as a date", () => {
  const at = (value: string): number | undefined => retryAfterMs(new Headers({ "retry-after": value }), 0);
  assert.equal(at("120"), 120_000);
  assert.equal(at(new Date(60_000).toUTCString()), 60_000);
  assert.equal(at("soon"), undefined);
  assert.equal(retryAfterMs(new Headers(), 0), undefined);
});

test("fetch learns from answers and holds requests back while the server rests", async () => {
  const gate = createServerGate();
  let now = 0;
  const sent: string[] = [];
  let status = 503;
  let headers: Record<string, string> = {};
  const fetch = gatedFetch(async (input) => {
    sent.push(String(input));
    return new Response(null, { status, headers });
  }, gate, () => now);

  headers = { "x-liveview-auth": "required" };
  for (let i = 0; i < 6; i++) await fetch("/api/tree");
  assert.equal(gate.resting(now), false, "a refusal for want of a session is an answer");

  headers = {};
  for (let i = 0; i < GATE_FAILURES; i++) await fetch("/api/tree");
  sent.length = 0;
  await assert.rejects(fetch("/api/tree"), ServerResting);
  await fetch("/api/version");
  await fetch("/auth/session");
  assert.deepEqual(sent, ["/api/version", "/auth/session"]);

  // What the reader does is worth asking for.
  sent.length = 0;
  status = 204;
  await fetch("/api/library", { method: "PUT" });
  now += 1;
  await fetch("/api/tree");
  assert.deepEqual(sent, ["/api/library", "/api/tree"]);
});

test("a cancelled request says nothing about the server, a timeout does", async () => {
  const gate = createServerGate();
  const fetch = gatedFetch(async () => {
    throw new Error("aborted");
  }, gate, () => 0);
  const send = async (signal: AbortSignal): Promise<void> => {
    await fetch("/api/tree", { signal }).catch(() => undefined);
  };
  for (let i = 0; i < 6; i++) await send(AbortSignal.abort());
  assert.equal(gate.resting(0), false);
  for (let i = 0; i < 5; i++) await send(AbortSignal.abort(new DOMException("late", "TimeoutError")));
  assert.equal(gate.resting(0), true);
});

test("a cancelled probe leaves its turn to the next request", async () => {
  const gate = createServerGate();
  let now = 0;
  let cancel = true;
  const fetch = gatedFetch(async () => {
    if (cancel) throw new Error("aborted");
    return new Response(null, { status: 200 });
  }, gate, () => now);
  for (let i = 0; i < GATE_FAILURES; i++) gate.failed(now);
  now = PROBE_FIRST_MS;
  await assert.rejects(fetch("/api/tree", { signal: AbortSignal.abort() }));
  cancel = false;
  assert.equal((await fetch("/api/tree")).status, 200);
  assert.equal(gate.resting(now), false);
});

test("a request from before the rest that is cancelled does not end the probe's turn", async () => {
  const gate = createServerGate();
  const controller = new AbortController();
  const fetch = gatedFetch((_input, init) =>
    new Promise((_resolve, reject) => {
      init?.signal?.addEventListener("abort", () => reject(new Error("aborted")));
    }), gate, () => PROBE_FIRST_MS);
  const old = fetch("/api/tree", { signal: controller.signal });
  for (let i = 0; i < GATE_FAILURES; i++) gate.failed(0);
  void fetch("/api/books");
  controller.abort();
  await assert.rejects(old);
  await assert.rejects(fetch("/api/tree"), ServerResting);
});
