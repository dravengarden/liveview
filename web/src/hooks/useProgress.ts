import { useCallback, useEffect, useRef } from "react";
import { type MirroredStore, mirroredStore } from "@/_sync/mod.ts";
import { progressBackend } from "@/syncBackends";
import { contentFetch } from "@/native-sync";
import type { ProgressEntry } from "@/types/content.domain";
import { seedScrollCache } from "@/scrollCache";

const SAVE_DEBOUNCE_MS = 800;

export interface UseProgress {
  /** Fetch a book's saved positions into the cache; returns the most-recently
   *  read entry (for "resume last chapter"), or null. */
  loadBook: (slug: string) => Promise<ProgressEntry | null>;
  /** Fetch ALL of a book's saved positions (newest first) into the cache, for
   *  rendition-aware resume: text + audio chapters share one per-book progress
   *  table, so resuming a rendition must pick the newest row whose path is in
   *  THAT rendition's spine — not the globally-newest (which may be the other
   *  rendition). Seeds the scroll cache too. */
  loadBookRows: (slug: string) => Promise<ProgressEntry[]>;
  /** Fetch the latest-read chapter of every book (newest first), for the
   *  landing "continue reading" indicators. Also seeds the scroll cache. */
  loadRecent: () => Promise<ProgressEntry[]>;
  /** Cached scroll ratio for a doc path, or undefined if none. */
  savedScroll: (path: string) => number | undefined;
  /** Record a doc's scroll ratio; persists to the backend, debounced per path. */
  save: (path: string, scroll: number) => void;
}

/**
 * Reading-progress client. Each open doc's scroll ratio is a `mirroredStore`
 * (state-based tier) over `/api/progress`, lazily created per path (like Matrix's
 * per-session qClient) — debounced server push (800ms), remote-wins reconcile.
 *
 * The synchronous read side (`savedScroll`) is served from a ref cache (no
 * re-render on scroll) seeded by the BULK fetches (`loadBook` / `loadRecent`).
 * Those aggregates stay plain fetches — they are read-only views over many docs,
 * not a per-doc store. A scroll write updates BOTH the cache (instant) and the
 * doc's mirrored store (debounced server save).
 */
export function useProgress(): UseProgress {
  const ratios = useRef<Map<string, number>>(new Map());
  // Wall-clock ms of this device's last write per path (see seedScrollCache).
  const writtenAt = useRef<Map<string, number>>(new Map());
  // One mirrored store per open doc path, created on first write.
  const stores = useRef<Map<string, MirroredStore<number>>>(new Map());

  const storeFor = useCallback((path: string): MirroredStore<number> => {
    let store = stores.current.get(path);
    if (!store) {
      store = mirroredStore<number>({
        initial: ratios.current.get(path) ?? 0,
        remote: progressBackend(path),
        // Reading progress: a few hundred ms of scroll settles before we save.
        push: { debounceMs: SAVE_DEBOUNCE_MS },
      });
      stores.current.set(path, store);
    }
    return store;
  }, []);

  const loadBookRows = useCallback(
    async (slug: string): Promise<ProgressEntry[]> => {
      try {
        // cacheFirst: the audiobook switch AWAITS this (to pick the resume chapter),
        // so a network-first read here is what made the offline jump lag — it ate the
        // connect timeout. Serve the last-known rows from cache instantly; the live
        // progress is also tracked locally, so slightly-stale resume is fine.
        const res = await contentFetch(
          `/api/progress?book=${encodeURIComponent(slug)}`,
          { cacheFirst: true },
        );
        if (!res.ok) return [];
        const rows = (await res.json()) as ProgressEntry[];
        seedScrollCache(ratios.current, writtenAt.current, rows);
        return rows; // backend orders newest-first
      } catch {
        return [];
      }
    },
    [],
  );

  const loadBook = useCallback(
    async (slug: string): Promise<ProgressEntry | null> => {
      const rows = await loadBookRows(slug);
      return rows[0] ?? null;
    },
    [loadBookRows],
  );

  const loadRecent = useCallback(async (): Promise<ProgressEntry[]> => {
    try {
      // fresh: live history online, last-known offline (the reading-history view
      // came back empty offline because this was a raw network fetch).
      const res = await contentFetch("/api/progress/recent", { fresh: true });
      if (!res.ok) return [];
      const rows = (await res.json()) as ProgressEntry[];
      seedScrollCache(ratios.current, writtenAt.current, rows);
      return rows;
    } catch {
      return [];
    }
  }, []);

  const savedScroll = useCallback(
    (path: string): number | undefined => ratios.current.get(path),
    [],
  );

  const save = useCallback((path: string, scroll: number) => {
    // Instant local cache (drives savedScroll's synchronous read) + the doc's
    // mirrored store (debounced server push).
    ratios.current.set(path, scroll);
    writtenAt.current.set(path, Date.now());
    storeFor(path).set(scroll);
  }, [storeFor]);

  // Flush every open doc's debounced progress write before the page is hidden,
  // so a backgrounded/closing tab doesn't drop the last scroll position. iOS
  // backgrounds the native shell and home-screen PWAs without `pagehide`, so
  // also flush when the document becomes hidden.
  useEffect(() => {
    const storeMap = stores.current;
    const flushAll = (): void => {
      for (const s of storeMap.values()) void s.flush();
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
  }, []);

  return { loadBook, loadBookRows, loadRecent, savedScroll, save };
}
