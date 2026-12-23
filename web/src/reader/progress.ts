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

export function createReadingProgress(): ReadingProgress {
  const ratios = new Map<string, number>();
  // Wall-clock ms of this device's last write per path (see seedScrollCache).
  const writtenAt = new Map<string, number>();
  // One mirrored store per open doc path, created on first write.
  const stores = new Map<string, MirroredStore<number>>();

  const storeFor = (path: string): MirroredStore<number> => {
    let store = stores.get(path);
    if (!store) {
      store = mirroredStore<number>({
        initial: ratios.get(path) ?? 0,
        remote: progressBackend(path),
        // Reading progress: a few hundred ms of scroll settles before we save.
        push: { debounceMs: SAVE_DEBOUNCE_MS },
      });
      stores.set(path, store);
    }
    return store;
  };

  const load = async (
    url: string,
    options: { cacheFirst: true } | { fresh: true },
  ): Promise<ProgressEntry[]> => {
    try {
      const res = await contentFetch(url, options);
      if (!res.ok) return [];
      const rows = (await res.json()) as ProgressEntry[];
      seedScrollCache(ratios, writtenAt, rows);
      return rows; // backend orders newest-first
    } catch {
      return [];
    }
  };

  return {
    // cacheFirst: the audiobook switch AWAITS this (to pick the resume chapter),
    // so a network-first read here is what made the offline jump lag — it ate the
    // connect timeout. Serve the last-known rows from cache instantly; the live
    // progress is also tracked locally, so slightly-stale resume is fine.
    loadBook: (slug) =>
      load(`/api/progress?book=${encodeURIComponent(slug)}`, { cacheFirst: true }),
    // fresh: live history online, last-known offline.
    loadRecent: () => load("/api/progress/recent", { fresh: true }),
    savedScroll: (path) => ratios.get(path),
    save: (path, scroll) => {
      ratios.set(path, scroll);
      writtenAt.set(path, Date.now());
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
