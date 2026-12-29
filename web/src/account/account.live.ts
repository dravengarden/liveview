import { Effect, Layer } from "effect";
import { sessionState, signIn, signOut } from "@/session.ts";
import { Account, SignOutFailed } from "./account.service.ts";

export const AccountLive = Layer.succeed(Account, {
  session: sessionState,
  signIn: Effect.promise(signIn),
  signOut: (options) =>
    Effect.flatMap(
      Effect.promise(() => signOut(options)),
      (result) =>
        result === "done" ? Effect.void : Effect.fail(new SignOutFailed({ reason: result })),
    ),
});
