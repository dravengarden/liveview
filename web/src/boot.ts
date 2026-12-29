// The waits before the first render, each with an end.
//
// Until React renders, a person sees only the static splash, and nothing but
// closing the app gets them out of it. So no local request may be waited for
// without a limit: an unanswered one costs a fallback, never the reader.

/** The native host answers `/origins` from memory. */
export const ORIGINS_LIMIT_MS = 2000;
/** Opening and indexing a large library on an old phone takes a few seconds. */
export const REPLICA_LIMIT_MS = 8000;

/** `work`, or a rejection once `limitMs` have passed. The signal lets the work
 *  stop, but the limit also holds for work that ignores it. */
export async function withLimit<T>(
  work: (signal: AbortSignal) => Promise<T>,
  limitMs: number,
  what: string,
): Promise<T> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  // oxlint-disable-next-line promise/avoid-new
  const late = new Promise<never>((_resolve, reject) => {
    timer = globalThis.setTimeout(() => {
      reject(new Error(`${what} did not answer within ${limitMs} ms`));
      controller.abort();
    }, limitMs);
  });
  try {
    return await Promise.race([work(controller.signal), late]);
  } finally {
    globalThis.clearTimeout(timer);
  }
}

/** Leave a trace of how far the start came (`performance.getEntriesByType`). */
export function markBoot(stage: string): void {
  globalThis.performance?.mark?.(`lv-boot:${stage}`);
}

/** Start the replica, but let the reader start without it when that fails or
 *  takes too long. A replica that is ready later is used from then on. */
export async function startReplica(
  init: () => Promise<void>,
  use: {
    readonly enable: () => void;
    readonly disable: () => void;
    /** What needs the replica in use; the start waits for it within the limit. */
    readonly ready: () => Promise<void>;
  },
  limitMs = REPLICA_LIMIT_MS,
): Promise<void> {
  const ready = init();
  let late = false;
  try {
    await withLimit(() => ready.then(() => late ? undefined : use.ready()), limitMs, "The replica");
    markBoot("replica");
  } catch (error) {
    console.error("Replica init failed; continuing network-only:", error);
    late = true;
    use.disable();
    markBoot("without-replica");
    void ready.then(() => {
      use.enable();
      markBoot("replica-late");
      return use.ready();
    }).catch(() => undefined);
  }
}
