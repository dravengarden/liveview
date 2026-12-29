import assert from "node:assert/strict";
import { test } from "node:test";
import { startReplica, withLimit } from "./boot.ts";

const never = (): Promise<void> => new Promise<void>(() => undefined);

function switches(): { log: string[]; enable: () => void; disable: () => void; ready: () => Promise<void> } {
  const log: string[] = [];
  return {
    log,
    enable: () => void log.push("enable"),
    disable: () => void log.push("disable"),
    ready: async () => void log.push("ready"),
  };
}

test("a replica that never answers does not keep the reader on its splash", async (t) => {
  t.mock.method(console, "error", () => undefined);
  const use = switches();
  await startReplica(never, use, 10);
  assert.deepEqual(use.log, ["disable"]);
});

test("a replica that is ready late is used from then on", async (t) => {
  t.mock.method(console, "error", () => undefined);
  const use = switches();
  let answer = (): void => undefined;
  const late = new Promise<void>((resolve) => {
    answer = resolve;
  });
  await startReplica(() => late, use, 10);
  assert.deepEqual(use.log, ["disable"]);
  answer();
  await late;
  await new Promise((resolve) => setTimeout(resolve, 5));
  assert.deepEqual(use.log, ["disable", "enable", "ready"]);
});

test("a replica that fails stays off, one in time is never turned off", async (t) => {
  t.mock.method(console, "error", () => undefined);
  const failed = switches();
  await startReplica(() => Promise.reject(new Error("blocked")), failed, 10);
  await new Promise((resolve) => setTimeout(resolve, 5));
  assert.deepEqual(failed.log, ["disable"]);
  const good = switches();
  await startReplica(() => Promise.resolve(), good, 10);
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.deepEqual(good.log, ["ready"]);
});

test("a limit ends work that ignores its signal, and tells work that listens", async () => {
  let aborted = false;
  await assert.rejects(
    withLimit((signal) => {
      signal.addEventListener("abort", () => {
        aborted = true;
      });
      return never();
    }, 5, "The host"),
    /The host did not answer within 5 ms/,
  );
  assert.equal(aborted, true);
  assert.equal(await withLimit(() => Promise.resolve(7), 5, "The host"), 7);
});
