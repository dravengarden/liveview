// The limits that the README names. Raise one only together with that table, and say why.

import assert from "node:assert/strict";
import { test } from "node:test";
import { growth, HOSTILE, ORDINARY, sizes, speed } from "./bench.ts";

/** Time as a multiple of the reference loop, so that it holds on a slow or busy machine. */
const RELATIVE: Readonly<Record<string, number>> = { english: 1.3, chinese: 1.9, mixed: 1.5 };

/** Bytes after gzip except for the already-compressed WOFF2 file. */
const SIZES: Readonly<Record<string, number>> = {
  "base.css": 700,
  "theme.css": 3000,
  "variants.css": 1800,
  "own code": 54_000,
  contract: 2200,
  languages: 170_000,
  diagramStyles: 3200,
  componentStyles: 2700,
  inter: 50_000,
  client: 15_000,
};

/** For four times the length. In step it is 4, with the square of the length 16. */
const GROWTH = 8;

test("ordinary documents stay within their time", { timeout: 60_000 }, async () => {
  for (const [name, make] of Object.entries(ORDINARY)) {
    const limit = RELATIVE[name] ?? 0;
    let best = Infinity;
    // Noise only adds time.
    for (let attempt = 0; attempt < 4 && best > limit; attempt += 1) {
      best = Math.min(best, (await speed(make(50_000))).relative);
    }
    assert.ok(best <= limit, `${name}: ${best.toFixed(2)} × the reference`);
  }
});

test("the time grows in step with the length, whatever the document holds", { timeout: 180_000 }, async () => {
  const slow: string[] = [];
  for (const [name, make] of Object.entries({ ...ORDINARY, ...HOSTILE })) {
    const times = await growth(make, GROWTH);
    if (times > GROWTH) slow.push(`${name}: ${times.toFixed(1)}`);
  }
  assert.deepEqual(slow, []);
});

test("the stylesheets and the package's own code stay small", async () => {
  const found = await sizes();
  assert.deepEqual(Object.keys(found), Object.keys(SIZES));
  for (const [name, size] of Object.entries(found)) assert.ok(size <= (SIZES[name] ?? 0), `${name}: ${size} bytes`);
});
