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

test("a book is downloaded whole on mobile data only once the reader asked for it", () =>
  withDocument(async () => {
    const { allowMobileData } = await import("./mobile-data.ts");
    const orders: string[][] = [];
    const { preloader } = recorder();
    const start = bookPreloadDriver({
      ...preloader,
      configure: (_jobs, order) => void orders.push(order),
    }, () => true);
    const paths = ["tide/1.md", "tide/2.md", "tide/3.md", "tide/4.md", "tide/5.md"];
    const network = (type: string): void => {
      const connection = Object.assign(new EventTarget(), { type });
      Object.defineProperty(navigator, "connection", { value: connection, configurable: true });
    };
    network("cellular");
    const stop = start({ paths, jobs: [], focus: "tide/1.md" });
    try {
      assert.deepEqual(orders.at(-1), paths.slice(0, 3));
      allowMobileData("ebb");
      assert.equal(orders.at(-1)?.length, 3, "another book");
      allowMobileData("tide");
      assert.deepEqual(orders.at(-1), paths);
    } finally {
      stop();
    }
    localStorage.clear();
    network("wifi");
    start({ paths, jobs: [], focus: "tide/1.md" })();
    assert.deepEqual(orders.at(-1), paths);
  }));
