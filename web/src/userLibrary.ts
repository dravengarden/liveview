import { memoryStore, type ReadableStore } from "./_store/store.domain.ts";
import { remoteUrl } from "./apiBase.ts";
import type { LibraryOperation, UserLibrary } from "./libraryOrganization.domain.ts";
import {
  isLiveSocketConnected,
  onLibraryUpdate,
  onLiveSocketReconnect,
  pollTickDue,
} from "./liveSocket.ts";
import { contentFetch } from "./native-sync.ts";
import { cacheReplicaMetadata } from "./replica/mod.ts";

export interface UserLibraryClient {
  /** The last acknowledged folders, refreshed while subscribed. */
  readonly library: ReadableStore<UserLibrary | null>;
  readonly canUndo: ReadableStore<boolean>;
  /** Rejects with the server's reason when a change is not accepted. */
  readonly change: (operations: readonly LibraryOperation[]) => Promise<void>;
  readonly undo: () => Promise<void>;
}

/** Metadata reads use the replica; mutations require an acknowledged server revision. */
export function userLibraryClient(): UserLibraryClient {
  const library = memoryStore<UserLibrary | null>(null);
  const canUndo = memoryStore(false);
  let undoRevision: number | null = null;
  let acknowledged: number | null = null;
  let lastRefreshAt = 0;
  let busy = false;

  const setUndo = (revision: number | null): void => {
    undoRevision = revision;
    canUndo.set(revision !== null);
  };

  const refresh = async (): Promise<void> => {
    lastRefreshAt = Date.now();
    try {
      const response = await contentFetch("/api/library", { fresh: true });
      if (!response.ok) throw new Error("Library organization unavailable");
      const next: UserLibrary = await response.json();
      if (acknowledged !== null && next.revision > acknowledged) setUndo(null);
      acknowledged = Math.max(acknowledged ?? 0, next.revision);
      library.set((previous) => previous && previous.revision >= next.revision ? previous : next);
    } catch { /* Keep the last acknowledged tree during an outage. */ }
  };

  const watch = (): () => void => {
    void refresh();
    const onFocus = (): void => {
      void refresh();
    };
    globalThis.addEventListener("focus", onFocus);
    // The server pushes `LibraryUpdate` on every organization write, so a
    // connected socket needs only the slow safety-net poll; refetch on a push
    // that is newer than what this client already acknowledged, and after a
    // reconnect that may have missed one.
    const offPush = onLibraryUpdate((revision) => {
      if (revision > (acknowledged ?? -1)) void refresh();
    });
    const offReconnect = onLiveSocketReconnect(onFocus);
    const timer = globalThis.setInterval(() => {
      if (
        document.visibilityState === "visible" &&
        pollTickDue(isLiveSocketConnected(), lastRefreshAt, Date.now())
      ) void refresh();
    }, 30000);
    return () => {
      globalThis.removeEventListener("focus", onFocus);
      offPush();
      offReconnect();
      globalThis.clearInterval(timer);
    };
  };

  const mutate = async (
    operations: readonly LibraryOperation[],
    undo_revision?: number,
  ): Promise<void> => {
    const base = library.get();
    if (!base || busy) throw new Error("Library organization unavailable");
    busy = true;
    try {
      const response = await fetch(remoteUrl("/api/library"), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ revision: base.revision, operations, undo_revision }),
      });
      if (!response.ok) {
        if (response.status === 409) await refresh();
        throw new Error(await response.text());
      }
      const next: UserLibrary = await response.json();
      await cacheReplicaMetadata("/api/library", next);
      if ((acknowledged ?? 0) <= next.revision) {
        acknowledged = next.revision;
        setUndo(undo_revision === undefined ? base.revision : null);
      }
      library.set((previous) => previous && previous.revision > next.revision ? previous : next);
    } finally {
      busy = false;
    }
  };

  let watchers = 0;
  let stop: (() => void) | undefined;
  return {
    library: {
      get: library.get,
      subscribe: (listener) => {
        const off = library.subscribe(listener);
        if (++watchers === 1) stop = watch();
        return () => {
          off();
          if (--watchers === 0) stop?.();
        };
      },
    },
    canUndo,
    change: (operations) => mutate(operations),
    undo: () => undoRevision === null ? Promise.resolve() : mutate([], undoRevision),
  };
}
