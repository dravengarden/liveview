import { test } from "bun:test";
import assert from "node:assert/strict";
import { mergeFixtures } from "@construct/core";
import { RegistryContext } from "@effect/atom-react";
import { Effect, Layer } from "effect";
import { AsyncResult } from "effect/reactivity";
import { memoryStore } from "@/_store/store.domain.ts";
import { English } from "@/i18n/i18n.fixtures.ts";
import { libraryFixture, UnknownLibrary } from "@/library/library.fixtures.ts";
import { en } from "@/locales/en.ts";
import { zh } from "@/locales/zh.ts";
import { SIGN_IN_PROBLEMS, type SessionState } from "@/session.domain.ts";
import { withDocument } from "@/testing/dom.ts";
import { seededRegistry } from "@/testing/registry.ts";
// Loaded before any document exists; see library.test.tsx.
import { SignInGateConnector } from "./account.connector.tsx";
import { problems, SignedIn, SignedOut, SigningIn, SignInOff } from "./account.fixtures.ts";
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

test("the sign-in page replaces only a shelf without books", async () => {
  await withDocument(async () => {
    const { act } = await import("react");
    const { createRoot } = await import("react-dom/client");
    const shown = async (
      account: typeof SignedOut,
      library: typeof UnknownLibrary,
    ): Promise<string> => {
      const registry = seededRegistry(mergeFixtures(English, mergeFixtures(library, account)));
      const host = document.body.appendChild(document.createElement("div"));
      const root = createRoot(host);
      await act(async () =>
        root.render(
          <RegistryContext.Provider value={registry}>
            <SignInGateConnector>the shelf</SignInGateConnector>
          </RegistryContext.Provider>,
        )
      );
      const text = host.textContent ?? "";
      await act(async () => root.unmount());
      return text;
    };
    const word = (key: string): string => {
      const text = en[`account.${key}`];
      assert.ok(text);
      return text;
    };
    const first = await shown(SignedOut, UnknownLibrary);
    assert.ok(first.includes(word("welcome")) && !first.includes("the shelf"));
    assert.ok((await shown(problems.expired, UnknownLibrary)).includes(word("expired")));
    assert.ok((await shown(SigningIn, UnknownLibrary)).includes(word("signingIn")));
    for (const account of [SignedIn, SignInOff]) {
      assert.equal(await shown(account, UnknownLibrary), "the shelf");
    }
    assert.equal(await shown(problems.ended, libraryFixture({})), "the shelf");
  });
});
