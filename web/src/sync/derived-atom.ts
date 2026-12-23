import { Option } from "effect";
import { Atom } from "effect/reactivity";
import { keepUnchanged } from "./keep-unchanged.ts";

/** An atom computed as an object or array from others, which notifies only when
 *  the content of the result changed. */
export function derivedAtom<T>(read: (get: Atom.AtomContext) => T): Atom.Atom<T> {
  return Atom.make((get) => {
    const next = read(get);
    return Option.match(get.self<T>(), {
      onNone: () => next,
      onSome: (prev) => keepUnchanged(prev, next),
    });
  });
}
