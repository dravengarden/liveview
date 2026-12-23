// Which text chapters can be read while the server is out of reach.

import { memoryStore, type ReadableStore } from "@/_store/store.domain.ts";

type Paths = ReadonlySet<string> | null;

/** A single failed request also reads as unreachable until the next answer;
 *  only a spell that lasts dims the library, so a blip never flickers it. */
const SETTLE_MS = 1_500;

/** The paths `read` returns during an offline spell, and null outside one. It is
 *  read once per spell, because nothing new arrives offline, and only while
 *  something subscribes. */
export function downloadedText(
  offline: ReadableStore<boolean>,
  read: () => Promise<Paths>,
  settleMs = SETTLE_MS,
): ReadableStore<Paths> {
  const paths = memoryStore<Paths>(null);
  let readers = 0;
  let stop: (() => void) | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  /** The spell being shown; undefined online. */
  let spell: symbol | undefined;

  const end = (): void => {
    clearTimeout(timer);
    spell = undefined;
    paths.set(null);
  };
  const follow = (): void => {
    if (!offline.get()) return end();
    if (spell) return;
    const current = spell = Symbol("offline spell");
    timer = setTimeout(() => {
      void read()
        .then((found) => {
          if (spell === current) paths.set(found);
        })
        .catch(() => undefined); // Null already says "cannot tell".
    }, settleMs);
  };
  return {
    get: paths.get,
    subscribe: (listener) => {
      const unsubscribe = paths.subscribe(listener);
      if (readers++ === 0) {
        stop = offline.subscribe(follow);
        follow();
      }
      return () => {
        unsubscribe();
        if (--readers > 0) return;
        stop?.();
        end();
      };
    },
  };
}
