import { test } from "bun:test";
import assert from "node:assert/strict";
import { withDocument } from "@/testing/dom.ts";
import { waitingClock } from "./waiting-clock.ts";

test("the waiting clock runs only while it is read on a visible page", () =>
  withDocument(async () => {
    const running = new Set<unknown>();
    const { setInterval: start, clearInterval: stop } = globalThis;
    let nextId = 0;
    globalThis.setInterval = ((_run: () => void) => {
      running.add(++nextId);
      return nextId;
    }) as never;
    globalThis.clearInterval = ((id: unknown) => {
      running.delete(id);
    }) as never;
    try {
      let visibility = "visible";
      Object.defineProperty(document, "visibilityState", { configurable: true, get: () => visibility });
      const change = (next: string): void => {
        visibility = next;
        document.dispatchEvent(new Event("visibilitychange"));
      };
      const clock = waitingClock();
      assert.equal(running.size, 0);
      const first = clock.subscribe(() => undefined);
      const second = clock.subscribe(() => undefined);
      assert.equal(running.size, 1);
      change("hidden");
      assert.equal(running.size, 0);
      change("visible");
      assert.equal(running.size, 1);
      first();
      assert.equal(running.size, 1);
      second();
      assert.equal(running.size, 0);
      change("visible");
      assert.equal(running.size, 0);
    } finally {
      globalThis.setInterval = start;
      globalThis.clearInterval = stop;
    }
  }));
