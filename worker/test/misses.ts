import { local } from "../local.ts";
import assert from "node:assert/strict";
const mf = local({ HAWK: "A".repeat(43) });
try {
  const base = (await mf.ready).origin;
  const count = async () => Number((await fetch(base + "/api/version")).headers.get("x-worker-count"));
  const first = await count();
  assert.ok(first > 0);
  for (const dir of ["assets", "katex"])
    for (const mode of ["GET", "HEAD", "POST", "navigation"]) {
      const nav = mode === "navigation";
      const res = await fetch(base + "/" + dir + "/invented.js", {
        method: nav ? "GET" : mode,
        headers: nav ? { "sec-fetch-mode": "navigate" } : {},
      });
      assert.equal(res.status, mode === "POST" ? 405 : 404);
      assert.equal(res.headers.has("x-worker-count"), false);
      if (mode === "GET" || nav) assert.match(await res.text(), /Not found/);
    }
  assert.equal(await count(), first + 1);
  for (const param of ["%", "%x1", "%FF"])
    assert.equal((await fetch(base + "/api/manifest/" + param)).status, 404);
  // Deliberately uninitialized content database.
  const res = await fetch(base + "/api/manifest/Secret-Book-Title", {
    headers: { authorization: "Bearer " + "A".repeat(43) },
  });
  assert.equal(res.status, 503);
} finally {
  await mf.dispose();
}
