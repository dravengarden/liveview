import { test } from "bun:test";
import assert from "node:assert/strict";
import { Effect, Layer } from "effect";
import { AsyncResult } from "effect/reactivity";
import { renderToStaticMarkup } from "react-dom/server";
import { memoryStore } from "@/_store/store.domain.ts";
import { seededRegistry } from "@/testing/registry.ts";
import type { Banner } from "./connection.domain.ts";
import { applyUpdate, connectionBanner } from "./connection.model.ts";
import { Connection, UpdateFailed } from "./connection.service.ts";
import { ConnectionView, type ConnectionViewProps } from "./connection.view.tsx";

test("the banner atom follows the connection store", () => {
  const banner = memoryStore<Banner | undefined>(undefined);
  const registry = seededRegistry(Layer.succeed(Connection, { banner, applyUpdate: Effect.void }));
  const seen: (string | undefined)[] = [];
  registry.subscribe(connectionBanner, (value) => seen.push(value?.kind), { immediate: true });
  banner.set({ kind: "down" });
  banner.set({ kind: "reconnected" });
  banner.set(undefined);
  assert.deepEqual(seen, [undefined, "down", "reconnected", undefined]);
});

test("a failed update is reported and can be retried", () => {
  let attempts = 0;
  const registry = seededRegistry(Layer.succeed(Connection, {
    banner: memoryStore<Banner | undefined>({ kind: "update" }),
    applyUpdate: Effect.suspend(() =>
      ++attempts === 1 ? Effect.fail(new UpdateFailed({ cause: "offline" })) : Effect.void
    ),
  }));
  registry.mount(applyUpdate);
  registry.set(applyUpdate, undefined);
  assert.ok(AsyncResult.isFailure(registry.get(applyUpdate)));
  registry.set(applyUpdate, undefined);
  assert.ok(AsyncResult.isSuccess(registry.get(applyUpdate)));
  assert.equal(attempts, 2);
});

test("each state has one presentation, and an update waits for a tap", () => {
  const html = (props: Partial<ConnectionViewProps>): string =>
    renderToStaticMarkup(
      <ConnectionView kind={undefined} label="text" updating={false} onUpdate={() => undefined} {...props} />,
    ).replace(/<style[^>]*>.*?<\/style>/gs, "");
  assert.equal(html({}), "");
  for (const kind of ["down", "reconnected"] as const) {
    assert.match(html({ kind }), /role="status".*text/s);
    assert.doesNotMatch(html({ kind }), /<button/);
  }
  assert.match(html({ kind: "update" }), /<button[^>]*>text/);
  assert.match(html({ kind: "update", updating: true }), /<button[^>]*disabled/);
});
