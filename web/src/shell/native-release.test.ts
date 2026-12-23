import { test } from "bun:test";
import assert from "node:assert/strict";
import { withDocument } from "@/testing/dom.ts";
import { createNativeReleasePrompt } from "./native-release.ts";
import {
  compareNativeVersions,
  type NativeReleaseManifest,
  nativeReleaseOffer,
  validNativeReleaseManifest,
} from "./native-release.domain.ts";

const manifest: NativeReleaseManifest = {
  schema_version: 1,
  app_id: "app",
  latest_version: "2.0.0",
  channels: [
    { kind: "testflight", url: "itms-beta://x" },
    { kind: "app_store", url: "https://store.example" },
  ],
};

test("versions compare by number, and a prerelease precedes its release", () => {
  assert.equal(compareNativeVersions("1.9", "1.10.0"), -1);
  assert.equal(compareNativeVersions("v2.0", "2.0.0"), 0);
  assert.equal(compareNativeVersions("2.0.0-beta.2", "2.0.0-beta.10"), -1);
  assert.equal(compareNativeVersions("2.0.0", "2.0.0-beta"), 1);
  assert.equal(compareNativeVersions("nightly", "2.0.0"), null);
});

test("only a manifest of this app is trusted", () => {
  assert.ok(validNativeReleaseManifest(manifest, "app"));
  assert.ok(!validNativeReleaseManifest(manifest, "other"));
  assert.ok(!validNativeReleaseManifest(Object.assign({}, manifest, { channels: [{ kind: "web", url: "x" }] }), "app"));
  assert.ok(!validNativeReleaseManifest(null, "app"));
});

test("a newer release is offered until dismissed, unless it is mandatory", () => {
  assert.equal(nativeReleaseOffer("2.0.0", manifest, null), null);
  assert.equal(nativeReleaseOffer("nightly", manifest, null), null);
  assert.equal(nativeReleaseOffer("1.0.0", manifest, "2.0.0"), null);
  assert.equal(nativeReleaseOffer("1.0.0", manifest, "1.5.0")?.channel?.kind, "testflight");
  const preferred = nativeReleaseOffer("1.0.0", { ...manifest, preferred_channel: "app_store" }, null);
  assert.equal(preferred?.channel?.kind, "app_store");
  const required = { ...manifest, minimum_version: "1.5.0" };
  assert.equal(nativeReleaseOffer("1.0.0", required, "2.0.0")?.mandatory, true);
  assert.equal(nativeReleaseOffer("1.5.0", required, null)?.mandatory, false);
  assert.equal(nativeReleaseOffer("1.0.0", { ...manifest, channels: [] }, null)?.channel, undefined);
});

test("the release is checked now and on return to the foreground, and failures stay silent", () =>
  withDocument(async () => {
    const answers: (() => Response)[] = [
      () => {
        throw new TypeError("offline");
      },
      () => new Response("down", { status: 503 }),
      () => new Response("not json"),
      () => Response.json(manifest),
      () => new Response("down", { status: 503 }),
    ];
    let asked = 0;
    const original = globalThis.fetch;
    globalThis.fetch = (async () => answers[asked++]!()) as unknown as typeof fetch;
    const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 5));
    try {
      const prompt = createNativeReleasePrompt();
      const stop = prompt.watch({ appId: "app", manifestUrl: "/m", getCurrentVersion: async () => "1.0.0" });
      await settle();
      for (let i = 0; i < 2; i++) {
        document.dispatchEvent(new Event("visibilitychange"));
        await settle();
      }
      assert.equal(asked, 3);
      assert.equal(prompt.offer.get(), null);
      document.dispatchEvent(new Event("visibilitychange"));
      await settle();
      assert.equal(prompt.offer.get()?.latestVersion, "2.0.0");
      // A later failure keeps the offer.
      document.dispatchEvent(new Event("visibilitychange"));
      await settle();
      assert.equal(prompt.offer.get()?.latestVersion, "2.0.0");
      prompt.dismiss("app");
      assert.equal(prompt.offer.get(), null);
      assert.equal(localStorage.getItem("native-release-dismissed:app"), "2.0.0");
      stop();
      document.dispatchEvent(new Event("visibilitychange"));
      await settle();
      assert.equal(asked, 5);
    } finally {
      globalThis.fetch = original;
    }
  }));
