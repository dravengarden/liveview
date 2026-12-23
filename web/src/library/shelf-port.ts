// Where the app shell meets the Shelf service. The shell owns the catalog and
// the reading progress as React state; after each commit the library screen
// publishes the values it was given, by reference.

import { memoryStore, type Store } from "@/_store/store.domain.ts";
import type { Book, BookProgress } from "@/types/content.domain.ts";

export interface ShelfData {
  readonly books: Book[];
  readonly progress: Record<string, BookProgress>;
  readonly generating: ReadonlySet<string>;
  readonly unavailableOffline: ReadonlySet<string> | undefined;
}

type ShelfStores = { readonly [K in keyof ShelfData]: Store<ShelfData[K]> };

export function createShelfPort(): ShelfStores & { publish(data: ShelfData): void } {
  const stores: ShelfStores = {
    books: memoryStore<Book[]>([]),
    progress: memoryStore<Record<string, BookProgress>>({}),
    generating: memoryStore<ReadonlySet<string>>(new Set()),
    unavailableOffline: memoryStore<ReadonlySet<string> | undefined>(undefined),
  };
  return {
    ...stores,
    publish: (data) => {
      stores.books.set(data.books);
      stores.progress.set(data.progress);
      stores.generating.set(data.generating);
      stores.unavailableOffline.set(data.unavailableOffline);
    },
  };
}

/** The app's shelf: published by `landing.ts`, served by `LibraryLive`. */
export const shelfPort = createShelfPort();
