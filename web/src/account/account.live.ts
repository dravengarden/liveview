import { Effect, Layer } from "effect";
import { sessionState, signIn, signOut } from "@/session.ts";
import { Account, SignOutFailed } from "./account.service.ts";

export const AccountLive = Layer.succeed(Account, {
  session: sessionState,
  signIn: Effect.promise(signIn),
  signOut: (everywhere) =>
    Effect.flatMap(
      Effect.promise(() => signOut(everywhere)),
      (told) => told ? Effect.void : Effect.fail(new SignOutFailed()),
    ),
});
