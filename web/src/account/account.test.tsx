import { test } from "bun:test";
import assert from "node:assert/strict";
import { Effect, Layer } from "effect";
import { AsyncResult } from "effect/reactivity";
import { memoryStore } from "@/_store/store.domain.ts";
import { en } from "@/locales/en.ts";
import { zh } from "@/locales/zh.ts";
import { SIGN_IN_PROBLEMS, type SessionState } from "@/session.domain.ts";
import { seededRegistry } from "@/testing/registry.ts";
import { session, signIn, signOut } from "./account.model.ts";
import { Account, SignOutFailed } from "./account.service.ts";

test("the account follows the session, and a failed sign-out leaves it alone", () => {
  const store = memoryStore<SessionState>({ status: "signed-out", problem: null });
  let online = false;
  const registry = seededRegistry(Layer.succeed(Account, {
    session: store,
    signIn: Effect.sync(() => store.set({ status: "signed-in", endsAt: null })),
    signOut: () =>
      Effect.suspend(() =>
        online
          ? Effect.sync(() => store.set({ status: "signed-out", problem: null }))
          : Effect.fail(new SignOutFailed({ reason: "unreachable" }))
      ),
  }));
  registry.mount(session);
  registry.mount(signIn);
  registry.mount(signOut);
  registry.set(signIn, undefined);
  assert.equal(registry.get(session).status, "signed-in");
  registry.set(signOut, { everywhere: false });
  assert.ok(AsyncResult.isFailure(registry.get(signOut)));
  assert.equal(registry.get(session).status, "signed-in");
  online = true;
  registry.set(signOut, { everywhere: false });
  assert.equal(registry.get(session).status, "signed-out");
});

test("each outcome of a sign-in has words of its own in both languages", () => {
  for (const messages of [en, zh]) {
    const texts = ["signedOut", "signingIn", ...SIGN_IN_PROBLEMS].map((key) =>
      messages[`account.${key}`]
    );
    assert.ok(texts.every((text) => typeof text === "string" && text !== ""));
    assert.equal(new Set(texts).size, texts.length);
  }
});
