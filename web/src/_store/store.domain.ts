// The contract every synchronous store in the app implements: a per-device
// preference, a mirrored server value, a socket status or an engine snapshot.
// Services expose external state as one of these; see app/store-atom.ts.

/** Read side: a value you can read + subscribe to. `get()` must return a STABLE
 *  reference while unchanged (the useSyncExternalStore requirement). */
export interface ReadableStore<T> {
  get(): T;
  subscribe(listener: () => void): () => void;
}

/** Read + write. `set` accepts a value or an updater `(prev) => next`. */
export interface Store<T> extends ReadableStore<T> {
  set(next: T | ((prev: T) => T)): void;
}

/** An in-memory store. Notifies synchronously, and only when the value changes. */
export function memoryStore<T>(initial: T): Store<T> {
  let value = initial;
  const listeners = new Set<() => void>();
  return {
    get: () => value,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    set: (next) => {
      const resolved = typeof next === "function" ? (next as (prev: T) => T)(value) : next;
      if (Object.is(resolved, value)) return;
      value = resolved;
      for (const listener of listeners) listener();
    },
  };
}
