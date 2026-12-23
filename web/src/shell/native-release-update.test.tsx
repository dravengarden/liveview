import { test } from "bun:test";
import assert from "node:assert/strict";
import { Effect, Layer } from "effect";
import { AsyncResult } from "effect/reactivity";
import { memoryStore } from "@/_store/store.domain.ts";
import { watching } from "@/sync/watching.ts";
import { seededRegistry } from "@/testing/registry.ts";
import type { NativeReleaseOffer } from "./native-release.domain.ts";
import { nativeReleaseOffered, openNativeStore, watchNativeRelease } from "./native-release.model.ts";
import { NativeRelease, StoreUnavailable } from "./native-release.service.ts";

test("the check runs while mounted, once per manifest, and feeds the offer", () => {
  const offer = memoryStore<NativeReleaseOffer | null>(null);
  const log: string[] = [];
  const registry = seededRegistry(Layer.succeed(NativeRelease, {
    offer,
    watch: ({ manifestUrl }) =>
      watching(() => {
        log.push(`start ${manifestUrl}`);
        return () => void log.push("stop");
      }),
    dismiss: () => Effect.void,
    openStore: () => Effect.fail(new StoreUnavailable({ cause: "offline" })),
  }));
  // Props make a new object on every render; it names the same check.
  const stops = [1, 2].map(() => registry.mount(watchNativeRelease({ appId: "a", manifestUrl: "/m" })));
  assert.deepEqual(log, ["start /m"]);
  const seen: (string | undefined)[] = [];
  registry.subscribe(nativeReleaseOffered, (value) => seen.push(value?.latestVersion));
  offer.set({
    currentVersion: "1",
    latestVersion: "2",
    mandatory: false,
    releaseNotes: undefined,
    channel: undefined,
  });
  assert.deepEqual(seen, ["2"]);
  registry.mount(openNativeStore);
  registry.set(openNativeStore, "https://store.example");
  assert.ok(AsyncResult.isFailure(registry.get(openNativeStore)));
  for (const stop of stops) stop();
});
