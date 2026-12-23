import { Effect, type Scope } from "effect";

/** Runs until its scope closes. */
export type Watch = Effect.Effect<void, never, Scope.Scope>;

/** Run a start function that returns its own stop function. */
export function watching(start: () => () => void): Watch {
  return Effect.asVoid(
    Effect.acquireRelease(Effect.sync(start), (stop) => Effect.sync(stop)),
  );
}
