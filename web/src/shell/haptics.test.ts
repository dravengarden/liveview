import { test } from "bun:test";
import assert from "node:assert/strict";

import { haptic } from "./haptics.ts";

test("the web fallback vibrates once the page was tapped, or where that is unknown", async () => {
  const original = Object.getOwnPropertyDescriptor(globalThis, "navigator");
  const buzz = async (userActivation?: { hasBeenActive: boolean }): Promise<number[]> => {
    const buzzed: number[] = [];
    Object.defineProperty(globalThis, "navigator", {
      configurable: true,
      value: { vibrate: (ms: number) => void buzzed.push(ms), userActivation },
    });
    // Taps closer together than this are one tap.
    await new Promise((resolve) => setTimeout(resolve, 60));
    haptic("light");
    return buzzed;
  };
  try {
    assert.deepEqual(await buzz({ hasBeenActive: false }), []);
    assert.deepEqual(await buzz({ hasBeenActive: true }), [8]);
    assert.deepEqual(await buzz(), [8]);
  } finally {
    if (original) Object.defineProperty(globalThis, "navigator", original);
  }
});
