import type { ReadableStore } from "@/_store/store.domain.ts";

const SECOND = 1000;

/** The time of day in ms, once a second. It ticks only while it is read and the
 *  page is visible, and catches up when either begins again. */
export function waitingClock(): ReadableStore<number> {
  const listeners = new Set<() => void>();
  let now = Date.now();
  let timer: ReturnType<typeof setInterval> | undefined;
  const update = (): void => {
    now = Date.now();
    for (const listener of listeners) listener();
  };
  const run = (): void => {
    clearInterval(timer);
    if (document.visibilityState === "hidden") return;
    update();
    timer = setInterval(update, SECOND);
  };
  return {
    get: () => {
      // Nobody keeps it current while nothing reads it.
      if (listeners.size === 0 && Date.now() - now >= SECOND) now = Date.now();
      return now;
    },
    subscribe: (listener) => {
      listeners.add(listener);
      if (listeners.size === 1) {
        document.addEventListener("visibilitychange", run);
        run();
      }
      return () => {
        listeners.delete(listener);
        if (listeners.size > 0) return;
        clearInterval(timer);
        document.removeEventListener("visibilitychange", run);
      };
    },
  };
}
