// The audio switch of each book, as the server and this device's queue have it.

import { isLikelyOffline } from "@/connectivity.ts";
import { memoryStore, type ReadableStore, type Store } from "@/_store/store.domain.ts";
import { onPathIndexAdopted } from "@/replica/manifest.ts";
import { mutationDelivered } from "@/signals.ts";
import { keepUnchanged } from "@/sync/keep-unchanged.ts";
import { enqueueMutation, pendingValue } from "@/syncQueue.ts";
import { onChapterReady } from "@/syncStore.ts";
import { type AudioRequest, type BookAudio, bookAudio, isWorking } from "./book-audio.domain.ts";
import { speechCatalog } from "./speech.ts";
import type { SpeechCatalog } from "./voice-model.domain.ts";

/** How often a book is looked at while its audio is made. Each finished chapter
 *  is announced as well, but not over every connection. */
const POLL_MS = 10_000;

function requested(slug: string): AudioRequest | null {
  const raw = pendingValue("audio", slug);
  return raw === null ? null : JSON.parse(raw) as AudioRequest;
}

interface Followed {
  readonly store: Store<BookAudio | null>;
  catalog: SpeechCatalog | null;
  readers: number;
  stop: () => void;
}
const books = new Map<string, Followed>();

function show(slug: string, book: Followed): void {
  book.store.set((prev) => keepUnchanged(prev, bookAudio(book.catalog, requested(slug))));
}

/** Keep one book current until the returned function is called. */
function follow(slug: string, book: Followed): () => void {
  let stopped = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const take = (catalog: SpeechCatalog | null): void => {
    if (stopped || !catalog) return;
    book.catalog = catalog;
    show(slug, book);
  };
  let asking: Promise<void> | undefined;
  let again = false;
  const ask = async (): Promise<void> => {
    clearTimeout(timer);
    try {
      take(await speechCatalog({ bookSlug: slug }, true));
    } catch {
      // Without the server the last answer stands.
    }
    if (!stopped && isWorking(book.store.get())) timer = setTimeout(refresh, POLL_MS);
  };
  const refresh = (): void => {
    if (stopped || document.hidden || isLikelyOffline()) return;
    if (asking) {
      again = true;
      return;
    }
    asking = ask().finally(() => {
      asking = undefined;
      if (!again) return;
      again = false;
      refresh();
    });
  };
  const visible = (): void => {
    clearTimeout(timer);
    refresh();
  };
  show(slug, book);
  if (book.catalog) refresh();
  else {
    // What this device stored shows at once, and without a network.
    void speechCatalog({ bookSlug: slug }).then(take, () => undefined).finally(refresh);
  }
  const unsubscribe = [
    onPathIndexAdopted(refresh),
    onChapterReady((event) => {
      if (event.book === slug) refresh();
    }),
    mutationDelivered.subscribe((key) => {
      // What the server makes of it shows with its answer.
      if (key === `audio:${slug}`) refresh();
    }),
  ];
  document.addEventListener("visibilitychange", visible);
  globalThis.addEventListener("online", refresh);
  return () => {
    stopped = true;
    clearTimeout(timer);
    for (const stop of unsubscribe) stop();
    document.removeEventListener("visibilitychange", visible);
    globalThis.removeEventListener("online", refresh);
  };
}

function followed(slug: string): Followed {
  const known = books.get(slug);
  if (known) return known;
  const book: Followed = { store: memoryStore<BookAudio | null>(null), catalog: null, readers: 0, stop: () => undefined };
  books.set(slug, book);
  return book;
}

/** The audio of a book; null until something is known of it. It is kept current
 *  while someone reads it. */
export function bookAudioStore(slug: string): ReadableStore<BookAudio | null> {
  const book = followed(slug);
  return {
    get: book.store.get,
    subscribe(listener) {
      const unsubscribe = book.store.subscribe(listener);
      if (book.readers++ === 0) book.stop = follow(slug, book);
      return () => {
        unsubscribe();
        if (--book.readers === 0) book.stop();
      };
    },
  };
}

/** Have the server make the audio of a book, or stop it. Shown at once, and
 *  delivered with the queued edits of this device. */
export function requestBookAudio(slug: string, request: AudioRequest): void {
  enqueueMutation("audio", slug, JSON.stringify(request));
  show(slug, followed(slug));
}
