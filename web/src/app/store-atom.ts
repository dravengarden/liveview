// The bridge from state that lives outside Effect (a `persisted` or
// `mirroredStore` store, a socket status, the playback engine) to atoms.
//
// The external store stays the only owner of the value. An atom reads it on
// first use, follows its synchronous notifications, and writes through it, so
// code still on `useStore` and code on atoms re-render in the same commit.

import { RenderCause, tracked } from "@construct/runtime";
import { Effect } from "effect";
import { AsyncResult, Atom } from "effect/reactivity";
import type { ReadableStore, Store } from "@/_store/store.domain.ts";
import { type AppServices, AppRuntime } from "@/app-runtime.ts";

/** A value taken from a service, ready on first read.
 *
 *  Throws the tagged cause when the service is missing, and throws when a layer
 *  is still being acquired: every Live layer and Fixture must be acquired
 *  synchronously, or the first paint would have nothing to show. */
export function serviceAtom<A>(
  label: string,
  read: Effect.Effect<A, never, AppServices>,
): Atom.Atom<A> {
  const source = AppRuntime.atom(tracked(label, read));
  return Atom.make((get) => {
    const result = get(source);
    if (AsyncResult.isSuccess(result)) return result.value;
    if (AsyncResult.isFailure(result)) throw new RenderCause(result.cause);
    throw new Error(`"${label}" is not ready: acquire its layer synchronously`);
  });
}

const follow = <T>(get: Atom.AtomContext, store: ReadableStore<T>): T => {
  get.addFinalizer(store.subscribe(() => get.setSelf(store.get())));
  return store.get();
};

/** The current value of a store that a service exposes. */
export function storeAtom<T>(
  label: string,
  read: Effect.Effect<ReadableStore<T>, never, AppServices>,
): Atom.Atom<T> {
  const source = serviceAtom(label, read);
  return Atom.make((get) => follow(get, get(source)));
}

/** As `storeAtom`; writing the atom writes the store. */
export function writableStoreAtom<T>(
  label: string,
  read: Effect.Effect<Store<T>, never, AppServices>,
): Atom.Writable<T> {
  const source = serviceAtom(label, read);
  return Atom.writable(
    (get) => follow(get, get(source)),
    (ctx, next) => ctx.get(source).set(() => next),
  );
}
