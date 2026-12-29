import { tracked } from "@construct/runtime";
import { Effect } from "effect";
import { AppRuntime } from "@/app-runtime.ts";
import { storeAtom } from "@/app/store-atom.ts";
import { Account } from "./account.service.ts";

export const session = storeAtom("account session", Effect.map(Account, (s) => s.session));

export const signIn = AppRuntime.fn((_: void) =>
  tracked("sign in", Effect.flatMap(Account, (s) => s.signIn))
);

/** Ends this session, or every session with `everywhere`. */
export const signOut = AppRuntime.fn((options: { readonly everywhere: boolean }) =>
  tracked("sign out", Effect.flatMap(Account, (s) => s.signOut(options)))
);
