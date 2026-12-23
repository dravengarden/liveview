import { tracked } from "@construct/runtime";
import { Effect } from "effect";
import { Atom } from "effect/reactivity";
import { type AppServices, AppRuntime } from "@/app-runtime.ts";
import type { Watch } from "./watching.ts";

/** An atom that runs a service's watch from the first mount to the last
 *  unmount. It stops at once rather than after the registry's idle time, so a
 *  closed panel does no more work and reopening it starts afresh. */
export function whileMounted(label: string, read: Effect.Effect<Watch, never, AppServices>) {
  return Atom.setIdleTTL(AppRuntime.atom(tracked(label, Effect.flatten(read))), 0);
}
