import assert from "node:assert/strict";
import { test } from "node:test";
import { createRetryLimits, HOPELESS_FAILURES, RETRY_FIRST_MS, RETRY_MAX_MS } from "./retry-limits.ts";

const HOUR = 60 * 60_000;

function memory(): { getItem(key: string): string | null; setItem(key: string, value: string): void } {
  const values = new Map<string, string>();
  return {
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => void values.set(key, value),
  };
}

test("an unanswered address waits a minute, then twice as long, up to six hours", () => {
  const limits = createRetryLimits("k", memory);
  let now = 0;
  const waits: number[] = [];
  for (let i = 0; i < 12; i++) {
    limits.failed("a", "unanswered", now);
    const at = limits.retryAt("a") ?? 0;
    assert.equal(limits.mayTry("a", at - 1), false);
    assert.equal(limits.mayTry("a", at), true);
    waits.push(at - now);
    now = at;
  }
  assert.deepEqual(waits.slice(0, 3), [RETRY_FIRST_MS, 2 * RETRY_FIRST_MS, 4 * RETRY_FIRST_MS]);
  assert.equal(waits.at(-1), RETRY_MAX_MS);
  assert.equal(limits.mayTry("b", 0), true);
});

test("a refused address is asked at most three times a day", () => {
  const limits = createRetryLimits("k", memory);
  let tries = 0;
  for (let now = 0; now < 24 * HOUR; now += 60_000) {
    if (!limits.mayTry("a", now)) continue;
    tries += 1;
    limits.failed("a", "refused", now);
  }
  assert.equal(tries, 3);
  assert.equal(limits.mayTry("a", 24 * HOUR), true);
});

test("the waits survive a restart and end with success or the reader's wish", () => {
  const storage = memory();
  const first = createRetryLimits("k", () => storage);
  first.failed("a", "refused", 0);
  first.failed("b", "refused", 0);
  const second = createRetryLimits("k", () => storage);
  assert.equal(second.mayTry("a", 1), false);
  second.succeeded("a");
  assert.equal(second.mayTry("a", 1), true);
  second.clear();
  assert.equal(createRetryLimits("k", () => storage).mayTry("b", 1), true);
});

test("the memory is bounded, and neither broken nor missing storage stops it", () => {
  const storage = memory();
  const limits = createRetryLimits("k", () => storage);
  for (let i = 0; i < 700; i++) limits.failed(`a${i}`, "unanswered", 0);
  assert.equal(limits.mayTry("a0", 1), true);
  assert.equal(limits.mayTry("a699", 1), false);
  storage.setItem("k", "{broken");
  assert.equal(createRetryLimits("k", () => storage).mayTry("a699", 1), true);
  const without = createRetryLimits("k", () => {
    throw new Error("no storage");
  });
  without.failed("a", "unanswered", 0);
  assert.equal(without.mayTry("a", 1), false);
});

test("nothing waits for an address after three refusals, or ten failures in a row", () => {
  const limits = createRetryLimits("k", memory);
  for (const [kind, tries] of [["refused", 3], ["unanswered", HOPELESS_FAILURES]] as const) {
    for (let i = 1; i <= tries; i++) {
      assert.equal(limits.hopeless(kind, 0), false, `${kind} ${i}`);
      limits.failed(kind, kind, 0);
    }
    assert.equal(limits.hopeless(kind, 0), true, kind);
    limits.succeeded(kind);
    assert.equal(limits.hopeless(kind, 0), false, kind);
  }
});
