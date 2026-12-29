import { valueFixture } from "@construct/core";
import { Effect } from "effect";
import { memoryStore } from "@/_store/store.domain.ts";
import type { SessionState, SignInProblem } from "@/session.domain.ts";
import { Account, SignOutFailed } from "./account.service.ts";

const showing = (
  session: SessionState,
  signOut: Effect.Effect<void, SignOutFailed> = Effect.void,
) =>
  valueFixture(Account, {
    session: memoryStore(session),
    signIn: Effect.void,
    signOut: () => signOut,
  });

const after = (problem: SignInProblem | null) => showing({ status: "signed-out", problem });

/** A library without sign-in, which is the default. */
export const SignInOff = showing({ status: "off" });
export const SignedIn = showing({ status: "signed-in", endsAt: Date.UTC(2031, 4, 17, 9) });
export const SignedOut = after(null);
export const SigningIn = showing({ status: "signing-in" });
export const SignOutUnreachable = showing(
  { status: "signed-in", endsAt: null },
  Effect.fail(new SignOutFailed({ reason: "unreachable" })),
);

/** Each way a sign-in, or the session itself, ends. */
export const problems = {
  ended: after("ended"),
  elsewhere: after("elsewhere"),
  cancelled: after("cancelled"),
  denied: after("denied"),
  expired: after("expired"),
  refused: after("refused"),
  busy: after("busy"),
  unavailable: after("unavailable"),
  network: after("network"),
  outdated: after("outdated"),
  insecure: after("insecure"),
} satisfies Record<SignInProblem, unknown>;
