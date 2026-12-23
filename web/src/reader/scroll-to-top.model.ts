import { Atom } from "effect/reactivity";
import { watchScrolledPast } from "./scroll-watch.ts";

/** Whether one scroller is far enough down for a way back up. Mount `watch`
 *  after the scroller exists; it then keeps `shown` current. */
export function scrollToTop(target: { readonly current: HTMLElement | null }): {
  readonly shown: Atom.Atom<boolean>;
  readonly watch: Atom.Atom<void>;
} {
  const shown = Atom.make(false);
  return {
    shown,
    watch: Atom.make((get) => {
      if (target.current) {
        get.addFinalizer(
          watchScrolledPast(target.current, (value) => get.registry.set(shown, value)),
        );
      }
    }),
  };
}
