// The shelf as the other features know it: the reader's catalog and positions,
// the narration being generated, and the chapters left when the server is away.

import type { Context } from "effect";
import { memoryStore, type ReadableStore } from "@/_store/store.domain.ts";
import type { Language } from "@/i18n/i18n.domain.ts";
import { unavailableBooks } from "@/reader/offline.domain.ts";
import { shelfProgress } from "@/reader/progress.domain.ts";
import type { SyncStatus } from "@/sync/narration.domain.ts";
import type { Book, ProgressEntry, TreeNode } from "@/types/content.domain.ts";
import type { Shelf } from "./library.service.ts";

export interface ShelfSources {
  readonly books: ReadableStore<Book[]>;
  readonly loaded: ReadableStore<boolean>;
  readonly recent: ReadableStore<readonly ProgressEntry[]>;
  readonly textForest: ReadableStore<TreeNode[]>;
  readonly audioForest: ReadableStore<TreeNode[]>;
  readonly language: ReadableStore<Language>;
  readonly narration: ReadableStore<SyncStatus>;
  readonly downloadedText: ReadableStore<ReadonlySet<string> | null>;
}

type Values<S extends readonly ReadableStore<unknown>[]> = {
  readonly [K in keyof S]: S[K] extends ReadableStore<infer T> ? T : never;
};

/** A value computed from stores. It keeps its reference until one of them
 *  changed, and subscribes to them only while it has subscribers. */
export function derivedStore<const S extends readonly ReadableStore<unknown>[], T>(
  sources: S,
  derive: (...values: Values<S>) => T,
): ReadableStore<T> {
  const relay = memoryStore({});
  let inputs: unknown[] | undefined;
  let result: T;
  let readers = 0;
  let stops: (() => void)[] = [];
  return {
    get: () => {
      const next = sources.map((source) => source.get());
      if (!inputs || next.some((value, i) => !Object.is(value, inputs![i]))) {
        inputs = next;
        result = derive(...next as unknown as Values<S>);
      }
      return result;
    },
    subscribe: (listener) => {
      const unsubscribe = relay.subscribe(listener);
      if (readers++ === 0) {
        stops = sources.map((source) => source.subscribe(() => relay.set({})));
      }
      return () => {
        unsubscribe();
        if (--readers > 0) return;
        for (const stop of stops) stop();
        stops = [];
      };
    },
  };
}

export function shelfData(from: ShelfSources): Context.Service.Shape<typeof Shelf> {
  return {
    books: from.books,
    loaded: from.loaded,
    progress: derivedStore(
      [from.recent, from.textForest, from.audioForest, from.language],
      shelfProgress,
    ),
    generating: derivedStore(
      [from.narration],
      ({ books }) => new Set(books.filter((book) => book.pending > 0).map((book) => book.slug)),
    ),
    unavailableOffline: derivedStore([from.downloadedText, from.books], unavailableBooks),
  };
}
