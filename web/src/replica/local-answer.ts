// A database request may take long, and WebKit has left some unanswered for good.
// What a reader waits for asks a second time and then says so.

/** For one attempt. Reading a chapter takes a few hundredths of this. */
export const LOCAL_LIMIT_MS = 3_000;

/** The device's own storage did not answer. */
export class LocalSilence extends Error {
  constructor() {
    super("the stored copy could not be read in time");
    this.name = "LocalSilence";
  }
}

async function within<T>(work: Promise<T>, limitMs: number): Promise<{ readonly value: T } | undefined> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      work.then((value) => ({ value })),
      // oxlint-disable-next-line promise/avoid-new
      new Promise<undefined>((resolve) => {
        timer = globalThis.setTimeout(() => resolve(undefined), limitMs);
      }),
    ]);
  } finally {
    globalThis.clearTimeout(timer);
  }
}

/** `read`, asked twice before it is given up; the first attempt still counts
 *  when it answers during the second. Rejects with {@link LocalSilence}. */
export async function answered<T>(read: () => Promise<T>, limitMs = LOCAL_LIMIT_MS): Promise<T> {
  const first = read();
  const early = await within(first, limitMs);
  if (early) return early.value;
  // What comes after the end is nobody's error.
  first.catch(() => undefined);
  const second = read();
  second.catch(() => undefined);
  const late = await within(Promise.race([first, second]), limitMs);
  if (late) return late.value;
  throw new LocalSilence();
}
