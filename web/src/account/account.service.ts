import { Context, Data, type Effect } from "effect";
import type { ReadableStore } from "@/_store/store.domain.ts";
import type { SessionState } from "@/session.domain.ts";

/** Not everything that was asked for has ended. Unreachable: the server could not be
 *  told, so nothing did. Elsewhere: this device's session was over already, so the
 *  server would not end the others; `session` says so. */
export class SignOutFailed extends Data.TaggedError("SignOutFailed")<{
  readonly reason: "unreachable" | "elsewhere";
}> {}

/** This device's sign-in to a library that asks for one. Downloaded books and
 *  reading progress do not depend on it. */
export class Account extends Context.Service<Account, {
  readonly session: ReadableStore<SessionState>;
  /** Every outcome, failures included, shows in `session`. In a browser the page
   *  leaves for the sign-in service. */
  readonly signIn: Effect.Effect<void>;
  readonly signOut: (options: { readonly everywhere: boolean }) => Effect.Effect<void, SignOutFailed>;
}>()("liveview/Account") {}

export type AccountServices = Account;
