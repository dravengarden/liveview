import { test } from "bun:test";
import assert from "node:assert/strict";
import { withDocument } from "@/testing/dom.ts";
import { downloadPolicy } from "@/signals.ts";
import type { BookAudioPlan } from "./book-plan.domain.ts";
import { bookPreloadDriver } from "./book-preload.ts";

const plan = (focus: string): BookAudioPlan => ({ paths: ["a", "b"], jobs: [], focus });

function recorder() {
  const log: string[] = [];
  return {
    log,
    preloader: {
      configure: () => void log.push("configure"),
      invalidate: () => void log.push("invalidate"),
      nextWakeDelay: () => null,
      pause: () => void log.push("pause"),
      retry: () => void log.push("retry"),
      tick: async () => void log.push("tick"),
    },
  };
}

test("a plan released after its successor started leaves the preloader alone", () =>
  withDocument(async () => {
    const { log, preloader } = recorder();
    const start = bookPreloadDriver(preloader, () => true);
    const releaseFirst = start(plan("a"));
    const releaseSecond = start(plan("b"));
    log.length = 0;
    releaseFirst();
    assert.deepEqual(log, []);
    downloadPolicy.emit();
    assert.deepEqual(log, ["configure", "tick"]);
    releaseSecond();
    assert.equal(log.at(-1), "pause");
    log.length = 0;
    downloadPolicy.emit();
    assert.deepEqual(log, []);
  }));

test("a replaced plan no longer reacts, even before it is released", () =>
  withDocument(async () => {
    const { log, preloader } = recorder();
    const start = bookPreloadDriver(preloader, () => true);
    const first = start(plan("a"));
    const second = start(plan("b"));
    log.length = 0;
    downloadPolicy.emit();
    assert.deepEqual(log, ["configure", "tick"]);
    first();
    second();
  }));

test("nothing starts where audio cannot be cached", () =>
  withDocument(async () => {
    const { log, preloader } = recorder();
    bookPreloadDriver(preloader, () => false)(plan("a"))();
    assert.deepEqual(log, []);
  }));
