// How often this device asks for a body it failed to get. A failure is
// remembered across restarts, so neither reopening the app nor returning to it
// makes the device ask more often; only the reader's "Try again" does.

export const RETRY_FIRST_MS = 60_000;
export const RETRY_MAX_MS = 6 * 60 * 60_000;
/** A refusal rarely changes within the day. */
export const REFUSALS_PER_DAY = 3;
const DAY_MS = 24 * 60 * 60_000;
/** Oldest failures go first: forgetting one costs one more request. */
const REMEMBERED = 500;

/** Ten failures in a row take more than eight hours of trying. */
export const HOPELESS_FAILURES = 10;

/** How a request failed: the server said no (4xx), or gave no usable answer. */
export type FailureKind = "refused" | "unanswered";

interface Failure {
  readonly count: number;
  readonly retryAt: number;
  /** When the server refused, within the last day. */
  readonly refusedAt: readonly number[];
}

export interface RetryLimits {
  mayTry(address: string, now: number): boolean;
  /** When the address may be asked again; undefined when it never failed. */
  retryAt(address: string): number | undefined;
  failed(address: string, kind: FailureKind, now: number): void;
  succeeded(address: string): void;
  /** Whether nothing should wait for this address any more: a day's refusals are
   *  used up, or it failed {@link HOPELESS_FAILURES} times in a row. */
  hopeless(address: string, now: number): boolean;
  /** Whether any address waits for its next try. */
  waiting(now: number): boolean;
  /** The reader asked to try again. */
  clear(): void;
}

function isFailure(value: unknown): value is Failure {
  if (typeof value !== "object" || value === null) return false;
  const { count, retryAt, refusedAt } = value as Partial<Record<keyof Failure, unknown>>;
  return typeof count === "number" && typeof retryAt === "number" &&
    Array.isArray(refusedAt) && refusedAt.every((at) => typeof at === "number");
}

function parseFailures(raw: string | null): Map<string, Failure> {
  if (raw === null) return new Map();
  try {
    const entries: unknown = JSON.parse(raw);
    if (!Array.isArray(entries)) return new Map();
    return new Map(entries.flatMap((entry: unknown): [string, Failure][] =>
      Array.isArray(entry) && typeof entry[0] === "string" && isFailure(entry[1])
        ? [[entry[0], entry[1]]]
        : []
    ));
  } catch {
    // Losing the memory of failures costs a few requests, nothing else.
    return new Map();
  }
}

/** The wait after the nth failure in a row. */
export function retryDelay(count: number): number {
  return Math.min(RETRY_FIRST_MS * 2 ** (count - 1), RETRY_MAX_MS);
}

/** `storage` may be a getter, because reading `localStorage` can throw. */
export function createRetryLimits(
  key: string,
  storage: () => Pick<Storage, "getItem" | "setItem"> | undefined,
): RetryLimits {
  let failures: Map<string, Failure> | undefined;
  const load = (): Map<string, Failure> => {
    if (failures) return failures;
    let raw: string | null = null;
    try {
      raw = storage()?.getItem(key) ?? null;
    } catch {
      // Private mode: the limits hold for this session only.
    }
    failures = parseFailures(raw);
    return failures;
  };
  const save = (): void => {
    try {
      storage()?.setItem(key, JSON.stringify([...load()]));
    } catch {
      // As above; also when localStorage is full.
    }
  };
  return {
    mayTry: (address, now) => (load().get(address)?.retryAt ?? 0) <= now,
    retryAt: (address) => load().get(address)?.retryAt,
    failed(address, kind, now) {
      const known = load();
      const before = known.get(address);
      const count = (before?.count ?? 0) + 1;
      const refusedAt = [...before?.refusedAt ?? [], ...kind === "refused" ? [now] : []]
        .filter((at) => now - at < DAY_MS);
      const limited = refusedAt.length >= REFUSALS_PER_DAY ? (refusedAt[0] ?? now) + DAY_MS : 0;
      known.delete(address);
      known.set(address, { count, refusedAt, retryAt: Math.max(now + retryDelay(count), limited) });
      for (const oldest of known.keys()) {
        if (known.size <= REMEMBERED) break;
        known.delete(oldest);
      }
      save();
    },
    succeeded(address) {
      if (load().delete(address)) save();
    },
    hopeless(address, now) {
      const { count = 0, refusedAt = [] } = load().get(address) ?? {};
      return count >= HOPELESS_FAILURES ||
        refusedAt.filter((at) => now - at < DAY_MS).length >= REFUSALS_PER_DAY;
    },
    waiting: (now) => [...load().values()].some(({ retryAt }) => retryAt > now),
    clear() {
      load().clear();
      save();
    },
  };
}

/** The limits of every body this device downloads, by content hash. */
export const downloadLimits = createRetryLimits(
  "lv.download.failures.v1",
  () => globalThis.localStorage,
);

/** The limits of the packs, by address. A pack is a shortcut: while one waits,
 *  its bodies are asked for one by one, so the reader is not told of it. */
export const packLimits = createRetryLimits(
  "lv.pack.failures.v1",
  () => globalThis.localStorage,
);
