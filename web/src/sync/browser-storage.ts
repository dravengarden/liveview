// Browser storage is best-effort unless the browser grants persistence.

import { memoryStore, type ReadableStore } from "@/_store/store.domain.ts";
import type { BrowserStorage } from "./downloads.domain.ts";

export function createBrowserStorage(storage: () => Partial<StorageManager> | undefined): {
  readonly state: ReadableStore<BrowserStorage>;
  readonly inspect: () => void;
  /** Ask for persistence; false or a rejection means the browser declined. */
  readonly keep: () => Promise<boolean>;
} {
  const state = memoryStore<BrowserStorage>({ persistent: false, quotaBytes: null });
  const update = (change: Partial<BrowserStorage>): void =>
    state.set((prev) => ({ ...prev, ...change }));
  return {
    state,
    inspect() {
      void storage()?.persisted?.().then((persistent) => update({ persistent })).catch(() => undefined);
      void storage()?.estimate?.().then(({ quota }) => update({ quotaBytes: quota ?? null }))
        .catch(() => undefined);
    },
    async keep() {
      const persistent = await storage()?.persist?.() ?? false;
      update({ persistent });
      return persistent;
    },
  };
}
