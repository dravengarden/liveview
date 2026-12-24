import { test } from "bun:test";
import { deepStrictEqual } from "node:assert";
import { configuredRemotes, nativeOrigins } from "./apiBase";

test("native deployments exclude an OTA bundle's unrelated fallback server", () => {
  deepStrictEqual(configuredRemotes(
    ["https://reader.example", "https://reader-backup.example"],
    ["http://127.0.0.1:4160"],
    "https://retired.example",
  ), ["https://reader.example", "https://reader-backup.example"]);
});

test("older installed shells preserve their working endpoint across OTA updates", () => {
  deepStrictEqual(configuredRemotes([], ["http://127.0.0.1:4160"], "https://reader.example"),
    ["http://127.0.0.1:4160", "https://reader.example"]);
});

test("older shells without the origins bridge retain configured fallbacks", () => {
  deepStrictEqual(configuredRemotes([], ["https://reader.example", "https://reader.example"]),
    ["https://reader.example"]);
});

test("a native host that never answers does not hold the start", async () => {
  const real = globalThis.fetch;
  globalThis.fetch = (() => new Promise(() => undefined)) as unknown as typeof fetch;
  try {
    deepStrictEqual(await nativeOrigins(5), []);
  } finally {
    globalThis.fetch = real;
  }
});
