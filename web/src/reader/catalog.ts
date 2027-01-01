// The books and contents trees the reader and the shelf show, loaded
// cache-first and refreshed on every deploy.

import type { Context } from "effect";
import { memoryStore } from "@/_store/store.domain.ts";
import { loadContentsTree } from "@/audio/contents";
import { contentFetch, ensureAutoSync, nativeRefreshManifest } from "@/native-sync";
import { prefetchTrees } from "@/prefetch";
import { onPathsUpdated } from "@/replica/manifest.ts";
import { watching } from "@/sync/watching.ts";
import type { Book, ProgressEntry, TreeNode } from "@/types/content.domain";
import { keepIfSame, sameProgress, spineKey } from "./catalog.domain.ts";
import type { ReadingProgress } from "./progress.ts";
import { watchShelfRoot } from "./shelf-root-watch.ts";
import type { ReaderCatalog as ReaderCatalogTag } from "./reader.service.ts";

/** The lists the shelf is made of. */
const SHELF_LISTS = new Set(["/api/books", "/api/tree", "/api/tree?rendition=audio"]);

export type ReaderCatalog = Context.Service.Shape<typeof ReaderCatalogTag>;

export function createReaderCatalog(progress: Pick<ReadingProgress, "loadRecent">): ReaderCatalog {
  const books = memoryStore<Book[]>([]);
  const loaded = memoryStore(false);
  const textForest = memoryStore<TreeNode[]>([]);
  const audioForest = memoryStore<TreeNode[]>([]);
  const spines = memoryStore<Readonly<Record<string, TreeNode[]>>>({});
  const recent = memoryStore<readonly ProgressEntry[]>([]);

  // An error can have a JSON body of its own, which is not the resource.
  const json = async <T>(response: Response): Promise<T> => {
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    return await response.json() as T;
  };
  const fetchJson = async <T>(url: string, options?: { fresh: true }): Promise<T> =>
    json<T>(await contentFetch(url, options));

  const putSpine: ReaderCatalog["putSpine"] = (slug, rendition, nodes) =>
    spines.set((prev) => {
      const key = spineKey(slug, rendition);
      return prev[key] === nodes ? prev : { ...prev, [key]: nodes };
    });

  const revalidateBooks = async (): Promise<void> => {
    try {
      books.set(keepIfSame(await fetchJson<Book[]>("/api/books", { fresh: true })));
      loaded.set(true);
    } catch {
      /* offline / transient — the cached shelf stands */
    }
  };

  // The KEY native-shell subtlety: the offline content manifest (`by_url`) is
  // served STORE-FIRST and only refreshed on cold-launch/foreground, so
  // `/api/books` resolves to the STALE deploy until we refresh the manifest
  // FIRST. `nativeRefreshManifest()` re-pulls the replica manifest to the new
  // root on every platform (the PWA also serves chapters from the IDB replica).
  // Only THEN do the FRESH re-fetches resolve to the new content. Then re-warm
  // BOTH spines + re-seed the shelf tree so the new/changed book opens and
  // meters correctly.
  const refresh = async (): Promise<void> => {
    await nativeRefreshManifest();
    await revalidateBooks();
    const revalidate = (url: string): Promise<Response | undefined> =>
      contentFetch(url, { fresh: true }).catch(() => undefined);
    // The bare key seeds the shelf forest; the rendition keys are what the
    // open-book entry paths read. All three are revalidated, or one stays
    // stale across a deploy.
    const [bareTree, , audioTree] = await Promise.all([
      revalidate("/api/tree"),
      revalidate("/api/tree?rendition=text"),
      revalidate("/api/tree?rendition=audio"),
    ]);
    for (const [res, forest] of [[bareTree, textForest], [audioTree, audioForest]] as const) {
      if (!res) continue;
      try {
        forest.set(keepIfSame(await json<TreeNode[]>(res)));
      } catch {
        /* malformed — keep the prior forest, next deploy retries */
      }
    }
  };

  /** Show the stored lists again: an update of them has just been taken over. */
  const reread = async (): Promise<void> => {
    try {
      books.set(keepIfSame(await fetchJson<Book[]>("/api/books")));
      loaded.set(true);
      textForest.set(keepIfSame(await fetchJson<TreeNode[]>("/api/tree")));
      audioForest.set(keepIfSame(await fetchJson<TreeNode[]>("/api/tree?rendition=audio")));
    } catch {
      // What is shown stands.
    }
  };

  return {
    books,
    loaded,
    textForest,
    audioForest,
    spines,
    recent,
    putSpine,
    loadSpine: loadContentsTree,
    refresh,
    load: async () => {
      try {
        // STALE-WHILE-REVALIDATE. CACHE-FIRST render = instant shelf, online OR
        // offline, never a network wait. Then a background network revalidate
        // updates the shelf if a new book deployed since the cache was written —
        // so freshness costs nothing on the critical path.
        books.set(await fetchJson<Book[]>("/api/books"));
        loaded.set(true);
        void revalidateBooks();
        // Warm the sidebar spines (both renditions) so a shelf card can be OPENED
        // offline — entering a book fetches its spine first; uncached, the tap
        // would do nothing. Cheap (2 fetches), runs on every load.
        void prefetchTrees();
        // Seed the shelf forests for the progress meters, cache-first so it is
        // instant offline; `refresh` re-seeds them on deploy.
        for (const [url, forest] of [
          ["/api/tree", textForest],
          ["/api/tree?rendition=audio", audioForest],
        ] as const) {
          void fetchJson<TreeNode[]>(url)
            .then((nodes) => forest.set(keepIfSame(nodes)))
            .catch(() => undefined); // offline / transient — the cached meter stands
        }
        // Native shell: bulk-download the whole corpus into the offline content
        // cache (auto-download, default on, WiFi-only by default). Runs with
        // bounded concurrency native-side; no-op on web/PWA and when the user
        // turned auto-download off in settings.
        void ensureAutoSync();
      } catch (e) {
        console.error("Failed to fetch books:", e);
      }
    },
    // Keep the rows when they are identical: a new array would recompute every
    // meter and re-render every shelf card on each return from a book.
    refreshRecent: async () => {
      const rows = await progress.loadRecent();
      recent.set((prev) => (sameProgress(prev, rows) ? prev : rows));
    },
    applyTree: (forest, openSlug) => {
      // Live tree updates carry the text forest; the open book's text contents
      // (titles + audio metadata) are refreshed from their own endpoint.
      textForest.set(keepIfSame(forest));
      if (openSlug !== null) {
        void loadContentsTree(openSlug, "text", true)
          .then((next) => putSpine(openSlug, "text", next))
          .catch(() => undefined);
      }
      // A TreeUpdate is the server's post-`sync` broadcast — the corpus just
      // changed. This is the PRIMARY live-refresh path: a newly-deployed book
      // appears WITHOUT restarting the app.
      void refresh();
    },
    watchDeploys: watching(() => {
      const stopRoot = watchShelfRoot(refresh);
      const stopLists = onPathsUpdated((changed) => {
        if (changed.some(({ path }) => SHELF_LISTS.has(path))) void reread();
      });
      return () => {
        stopRoot();
        stopLists();
      };
    }),
  };
}
