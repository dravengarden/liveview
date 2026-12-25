// The reading-progress client. Each open doc's scroll ratio is a `mirroredStore`
// (state-based tier) over `/api/progress`, lazily created per path (like Matrix's
// per-session qClient) — debounced server push (800ms), remote-wins reconcile.
//
// The synchronous read side (`savedScroll`) is served from a cache seeded by the
// BULK fetches (`loadBook` / `loadRecent`). Those aggregates stay plain fetches —
// they are read-only views over many docs, not single mirrored values — while
// each write flows through the per-doc mirrored store.

import type { Context } from "effect";
import { type MirroredStore, mirroredStore } from "@/_sync/mod.ts";
import { contentFetch } from "@/native-sync";
import { seedScrollCache } from "@/scrollCache";
import { progressBackend } from "@/syncBackends";
import type { ProgressEntry } from "@/types/content.domain";
import type { ReadingPositions } from "./reader.service.ts";

export type ReadingProgress = Context.Service.Shape<typeof ReadingPositions>;

const SAVE_DEBOUNCE_MS = 800;

const POSITIONS_KEY = "lv-reading-positions";
const MAX_POSITIONS = 100;

/** This device's latest positions, oldest first. The next launch restores the
 *  reader from the local copy of the server's rows, which is older than the last
 *  thing read here: without these it would reopen a chapter where the session
 *  before left it, or at its top. */
function readPositions(): ProgressEntry[] {
  try {
    const rows: unknown = JSON.parse(localStorage.getItem(POSITIONS_KEY) ?? "[]");
    if (!Array.isArray(rows)) return [];
    return (rows as Partial<ProgressEntry>[]).filter((r): r is ProgressEntry =>
      typeof r?.path === "string" && typeof r.scroll === "number" &&
      typeof r.updated_at === "number"
    );
  } catch {
    return [];
  }
}

function writePositions(rows: readonly ProgressEntry[]): void {
  try {
    localStorage.setItem(POSITIONS_KEY, JSON.stringify(rows));
  } catch {
    // Private mode / quota: the server's rows still restore most positions.
  }
}

export function createReadingProgress(
  read: typeof contentFetch = contentFetch,
): ReadingProgress {
  const ratios = new Map<string, number>();
  // Wall-clock ms at which each known position was written (see seedScrollCache).
  const newestAt = new Map<string, number>();
  let positions = readPositions();
  seedScrollCache(ratios, newestAt, positions);
  const isOwn = (path: string): boolean => positions.some((r) => r.path === path);
  const watchers = new Set<{ readonly path: string; readonly onArrive: () => void }>();
  // One mirrored store per open doc path, created on first write.
  const stores = new Map<string, MirroredStore<number>>();

  const storeFor = (path: string): MirroredStore<number> => {
    let store = stores.get(path);
    if (!store) {
      store = mirroredStore<number>({
        // Equal to no position: the store sends only changes, and the first one
        // written here is news to the server.
        initial: Number.NaN,
        remote: progressBackend(path),
        // Reading progress: a few hundred ms of scroll settles before we save.
        push: { debounceMs: SAVE_DEBOUNCE_MS },
      });
      stores.set(path, store);
    }
    return store;
  };

  const adopt = async (res: Response): Promise<ProgressEntry[]> => {
    try {
      if (!res.ok) return [];
      const rows = (await res.json()) as ProgressEntry[];
      const watched = [...watchers].map((w) => ({ ...w, before: ratios.get(w.path) }));
      seedScrollCache(ratios, newestAt, rows);
      for (const { path, before, onArrive } of watched) {
        if (ratios.get(path) !== before) onArrive();
      }
      return rows; // backend orders newest-first
    } catch {
      return [];
    }
  };

  const load = async (
    url: string,
    options: { cacheFirst: true } | { fresh: true },
  ): Promise<ProgressEntry[]> => {
    try {
      // A server slower than the grace leaves us with the local copy; its rows
      // still count when they come.
      return await adopt(
        await read(
          url,
          "fresh" in options ? { ...options, onLate: (res) => void adopt(res) } : options,
        ),
      );
    } catch {
      return [];
    }
  };

  return {
    // cacheFirst: the audiobook switch AWAITS this (to pick the resume chapter),
    // so a network-first read here is what made the offline jump lag — it ate the
    // connect timeout. Serve the last-known rows from cache instantly; the live
    // progress is also tracked locally, so slightly-stale resume is fine.
    // A chapter about to be read needs the server's rows: the local copy, and this
    // device's own position too, may be older than what another device read since.
    // Only a chapter without a position of this device is worth waiting for them.
    loadBook: (slug, restoring) => {
      const url = `/api/progress?book=${encodeURIComponent(slug)}`;
      if (restoring === undefined) return load(url, { cacheFirst: true });
      const asked = load(url, { fresh: true });
      return isOwn(restoring) ? load(url, { cacheFirst: true }) : asked;
    },
    // fresh: live history online, last-known offline.
    loadRecent: () => load("/api/progress/recent", { fresh: true }),
    savedScroll: (path) => ratios.get(path),
    watchPosition: (path, onArrive) => {
      const watcher = { path, onArrive };
      watchers.add(watcher);
      return () => {
        watchers.delete(watcher);
      };
    },
    save: (path, scroll) => {
      const row: ProgressEntry = { path, scroll, updated_at: Date.now() };
      ratios.set(path, scroll);
      newestAt.set(path, row.updated_at);
      positions = [...positions.filter((r) => r.path !== path), row].slice(-MAX_POSITIONS);
      writePositions(positions);
      storeFor(path).set(scroll);
    },
    // iOS backgrounds the native shell and home-screen PWAs without `pagehide`,
    // so also flush when the document becomes hidden.
    start: () => {
      const flushAll = (): void => {
        for (const store of stores.values()) void store.flush();
      };
      const onVisibility = (): void => {
        if (document.visibilityState === "hidden") flushAll();
      };
      window.addEventListener("pagehide", flushAll);
      document.addEventListener("visibilitychange", onVisibility);
      return () => {
        window.removeEventListener("pagehide", flushAll);
        document.removeEventListener("visibilitychange", onVisibility);
      };
    },
  };
}
