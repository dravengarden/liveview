import { createSignal } from "@/_store/signal.ts";
import type { Store } from "@/_store/store.domain.ts";
import { downloadPolicy } from "@/signals.ts";

/** Download preferences live in localStorage, where the replica, the worker
 *  bridge and the audio preloader read them on their own. These stores add
 *  notification to that single owner and never hold a second copy. */
export function preferenceStores() {
  const reread = createSignal();
  return {
    /** Another tab may have written while nobody was looking. */
    reread: (): void => reread.emit(),
    store<T extends string | number | boolean>(read: () => T, write: (value: T) => void): Store<T> {
      return {
        get: read,
        subscribe(listener) {
          const stops = [reread.subscribe(listener), downloadPolicy.subscribe(listener)];
          return () => {
            for (const stop of stops) stop();
          };
        },
        set(next) {
          write(typeof next === "function" ? next(read()) : next);
          reread.emit();
        },
      };
    },
  };
}
