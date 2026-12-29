// The reader's location and every way it changes: opening books and chapters,
// edition and rendition switches, the URL hash, back/forward, the cold-relaunch
// resume and the return to the shelf. One navigation epoch orders all of them;
// see reader/history.domain.ts for the history policy.

import type { Context } from "effect";
import { memoryStore, type ReadableStore } from "@/_store/store.domain.ts";
import { logEvent } from "@/apm";
import { nativeNavPop, nativeNavPush, nativeNavReady } from "@/native-nav";
import { findFirstFile, hasFilePath } from "@/readerTree.domain";
import { hasPublished } from "@/replica/document.ts";
import { replicaInUse } from "@/replica/mod.ts";
import { REPLICA_FRESH_GRACE_MS } from "@/replica/schema.domain.ts";
import type { Book } from "@/types/content.domain";
import type { BookPrefs } from "./book-prefs.ts";
import type { ReaderCatalog } from "./catalog.ts";
import { warmRenderer } from "./published.ts";
import { createChapterStore } from "./chapter-store.ts";
import {
  entryLang,
  hashEntryLang,
  hashEntryRendition,
  resolveRendition,
  resumeTextPath,
} from "./entry.domain.ts";
import { historyMode, type NavSource } from "./history.domain.ts";
import {
  bookSlugOf,
  hashTokens,
  ON_SHELF,
  type ReaderLocation,
} from "./location.domain.ts";
import { getHashState, readResume, writeHash, writeResume } from "./location.ts";
import type { ReadingProgress } from "./progress.ts";
import { returnToShelf } from "./shelfTransition.ts";
import type { ReaderNavigation as ReaderNavigationTag } from "./reader.service.ts";

export type ReaderNavigation = Context.Service.Shape<typeof ReaderNavigationTag>;

export interface NavigationDeps {
  readonly catalog: Pick<ReaderCatalog, "books" | "recent" | "loadSpine" | "putSpine">;
  readonly prefs: Pick<BookPrefs, "of" | "save" | "load">;
  readonly progress: Pick<ReadingProgress, "loadBook">;
  /** Reads cannot reach the server. */
  readonly offline: ReadableStore<boolean>;
  /** A book turned out to have no audiobook to open. */
  readonly noAudiobook: () => void;
}

export function createReaderNavigation(
  { catalog, prefs, progress, offline, noAudiobook }: NavigationDeps,
): ReaderNavigation {
  const location = memoryStore<ReaderLocation>(ON_SHELF);
  /** Change the path only. The section belonged to the page being left. */
  const move = (path: string | null): void =>
    location.set(({ lang, rendition }) => ({ path, lang, rendition }));
  // The reading location saved on this device, read ONCE here — before `start`
  // clears it on the shelf — so the cold-relaunch resume sees it.
  const initialResume = readResume();
  let uiLanguage = (): string => "";
  let restored = false;
  // The navigation epoch: every open, restore and return to the shelf claims
  // it, and each async continuation checks it, so only the newest navigation
  // may change the reader.
  let epoch = 0;
  // The epoch of the latest restore. While it is the current one, the reader
  // still shows the page that is being left.
  let restoring = -1;
  const leaving = (): boolean => restoring === epoch;
  const bookOf = (path: string): Book | undefined =>
    catalog.books.get().find((b) => b.slug === bookSlugOf(path));

  const chapter = createChapterStore((req) =>
    openFile(req.path, req.lang, req.rendition, "redirect")
  );

  // Load the body of a text chapter in `lang`. A page missing in that edition
  // falls back to the book's default edition with an "untranslated" notice;
  // `lang` stays the selected edition regardless.
  const loadBody = (path: string, lang: string, rendition: string, arrive?: () => void, section?: string): void => {
    const pendingBack = arrive && leaving();
    const claimed = ++epoch;
    if (pendingBack) restoring = claimed;
    void chapter.load({ path, lang, rendition, section }, () => claimed === epoch, () => {
      if (restoring === claimed) restoring = -1;
      arrive?.();
    });
  };

  // Show a page. Its path, language and rendition change together: between two
  // changes the new rendition would show the old chapter.
  const show = (path: string, lang: string, rendition: string, section?: string): void => {
    const arrive = (): void => location.set({ path, lang, rendition, ...(section === undefined ? {} : { section }) });
    // Commit a stored page and its navigation together. Updating the shell
    // first would make WebKit lay out the outgoing chapter a second time.
    if (rendition !== "audio" && chapter.shown.get().published && hasPublished(path, rendition, lang)) {
      loadBody(path, lang, rendition, arrive, section);
      return;
    }
    arrive();
    // The audio rendition renders in the player off the location, so it needs no
    // /api/file fetch. The text read before is dropped: the next text page would
    // show it until its own has loaded.
    if (rendition === "audio") {
      epoch += 1;
      chapter.reset();
    } else loadBody(path, lang, rendition, undefined, section);
  };

  const open = (
    path: string,
    lang: string,
    rendition: string,
    source: NavSource,
    section?: string,
  ): void => {
    // Playback advancing on the page being left must not undo Back.
    if (source === "engine" && leaving()) return;
    const replace = historyMode(source, location.get().path === null) === "replace";
    logEvent("open_chapter", { book: bookSlugOf(path), chapter: path, lang, rendition });
    // The hash is the source of truth across a reload; see hashTokens for why
    // the language is always pinned and only a default rendition is omitted.
    const tokens = hashTokens(lang, rendition, bookOf(path));
    writeHash(path, tokens.lang, tokens.rendition, replace);
    show(path, lang, rendition, section);
    // Another device may have read on. The chapter does not wait for the answer;
    // the article takes it in while the reader has not moved.
    if (rendition !== "audio") void progress.loadBook(bookSlugOf(path), path);
  };

  const openFile: ReaderNavigation["openFile"] = (path, lang, rendition, source) =>
    open(path, lang, rendition, source);

  const openChapter: ReaderNavigation["openChapter"] = (path, source, section) => {
    const { lang, rendition } = location.get();
    open(path, lang, rendition, source, section);
  };

  // Open a book's AUDIO rendition INLINE (a normal page with the audio spine in
  // the contents and the read-along in the content area — not a popup). Target:
  // an explicit chapter (deep link / resume from the bubble), else this
  // rendition's resume chapter, else the first. Audio chapter ids differ from
  // text, so we never map a text position across — it lands on the audio
  // rendition's own chapter.
  const openAudiobook: ReaderNavigation["openAudiobook"] = (slug, path, source) => {
    const book = catalog.books.get().find((b) => b.slug === slug);
    const audio = book?.renditions.find((r) => r.kind === "audio");
    if (!book || !audio) {
      noAudiobook();
      return;
    }
    const lang = entryLang(audio, prefs.of(slug)?.lang, uiLanguage());
    // Still ENTER the book when no audio chapter can be opened: a tap that only
    // answers with a toast is a dead end.
    const enterAsText = (): void => openFile(`${slug}/README.md`, lang, "text", source);
    void (async () => {
      try {
        const spine = await catalog.loadSpine(slug, "audio");
        const root = spine.find((n) => n.path === slug);
        const scope = root ? [root] : spine;
        let target = path && hasFilePath(scope, path) ? path : null;
        if (!target) {
          // Resume the newest AUDIO chapter (the newest row whose path is in the
          // audio spine) — not the globally-newest row, which may be a text
          // chapter after reading.
          const rows = await progress.loadBook(slug);
          target = rows.find((r) => hasFilePath(scope, r.path))?.path ?? findFirstFile(scope);
        }
        if (!target) {
          enterAsText();
          return;
        }
        catalog.putSpine(slug, "audio", spine);
        openFile(target, lang, "audio", source);
      } catch (e) {
        // Offline and the audio spine isn't cached: reading still works, and
        // reconnecting (prefetchTrees warms both spines) restores audio.
        console.error("Failed to open audiobook:", e);
        enterAsText();
      }
    })();
  };

  const enterBook: ReaderNavigation["enterBook"] = (slug, renditionKind, source = "shelf") => {
    const book = catalog.books.get().find((b) => b.slug === slug);
    if (!book) return;
    // Native iOS shell only: snapshot the SHELF (the current view) as the pop
    // destination, but ONLY when entering FROM the shelf — chapter/rendition
    // switches inside a book keep the single shelf snapshot. No-op off-shell.
    if (location.get().path === null) nativeNavPush(slug);
    // No explicit kind (a shelf-card tap) ⇒ open in the rendition last used for
    // this book (server-side pref), else its default. An explicit kind (the
    // navbar switch) wins.
    const pref = prefs.of(slug);
    const rendition = resolveRendition(book, renditionKind, pref?.rendition);
    if (!rendition) return;
    if (rendition.kind === "audio") {
      openAudiobook(slug, undefined, source);
      return;
    }
    // OFFLINE-FIRST: NAVIGATE IMMEDIATELY — NEVER await the network before
    // showing the reader, or a card tap freezes whenever a read hangs. The entry
    // chapter comes SYNCHRONOUSLY from already-loaded recent progress (the
    // resume), else the book's README; its body then renders cache-first (or a
    // calm offline placeholder).
    openFile(
      resumeTextPath(catalog.recent.get(), slug) ?? `${slug}/README.md`,
      entryLang(rendition, pref?.lang, uiLanguage()),
      rendition.kind,
      source,
    );
    // Load this rendition's contents in the background, cache-first; it never
    // gates navigation.
    void catalog.loadSpine(slug, rendition.kind)
      .then((spine) => catalog.putSpine(slug, rendition.kind, spine))
      .catch(() => {
        // Offline and uncached: the reader still works from the entry above.
      });
  };

  const showShelf = (): void => {
    epoch += 1;
    move(null);
    chapter.reset();
  };

  // Restore the view (path, lang, rendition) encoded in the hash. Fetches the
  // matching rendition's spine, then loads the chapter (audio chapters route to
  // the player). Shared by the initial load and browser back/forward.
  const restoreFromHash = async (replaceHash: boolean): Promise<void> => {
    const { path, lang: hashLang, rendition: hashRendition } = getHashState();
    if (!path) {
      showShelf();
      return;
    }
    // Any later navigation (another back/forward, opening a chapter, returning
    // to the shelf) claims the epoch; this restore then stops after its awaits
    // instead of applying a stale tree or chapter over the newer view.
    // Until then the page being left stays as it is.
    const claimed = ++epoch;
    restoring = claimed;
    const book = bookOf(path);
    const rendition = hashEntryRendition(book, hashRendition);
    const lang = hashEntryLang(book, rendition, hashLang, uiLanguage());
    if (replaceHash) {
      // Normalise the hash without a history entry (see hashTokens).
      const tokens = hashTokens(lang, rendition, book);
      writeHash(path, tokens.lang, tokens.rendition, true);
    }
    const slug = bookSlugOf(path);
    // Contents, and the book's progress so that the article restores its scroll.
    // Neither is needed to show the chapter: a server that is slow to answer gets
    // the usual grace, and what comes later is still taken in.
    // Queue the document read first, ahead of low-priority spine and progress
    // transactions. A newer position can arrive until the first gesture.
    const local = hasPublished(path, rendition, lang);
    if (local) show(path, lang, rendition);
    const contents = catalog.loadSpine(slug, rendition)
      .then((spine) => catalog.putSpine(slug, rendition, spine))
      .catch((e: unknown) => console.error("Failed to fetch rendition tree:", e));
    const loaded = Promise.all([contents, progress.loadBook(slug, path)]);
    if (local) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([
      loaded,
      new Promise((resolve) => {
        timer = setTimeout(resolve, REPLICA_FRESH_GRACE_MS);
      }),
    ]);
    clearTimeout(timer);
    if (claimed !== epoch) return;
    show(path, lang, rendition);
  };

  // Resume the last reading location saved on this device. Fault-tolerant: the
  // saved book may have been removed since — log a warning, clear the stale
  // entry, and fall back to the shelf rather than crashing. Re-enters via the
  // hash so the normal restore path does the spine fetch, chapter load and
  // scroll restore.
  const resumeLastLocation = async (): Promise<void> => {
    if (!initialResume) return;
    if (!bookOf(initialResume.path)) {
      console.warn(
        `liveview: saved book "${bookSlugOf(initialResume.path)}" no longer exists; returning to the shelf`,
      );
      writeResume(null);
      return;
    }
    try {
      writeHash(initialResume.path, initialResume.lang, initialResume.rendition, true);
      await restoreFromHash(true);
    } catch (e) {
      console.warn(`liveview: failed to resume "${initialResume.path}":`, e);
      writeHash(null, null, null, true); // reset the URL so the shelf is clean
    }
  };

  // Waits for the books so deep-link rendition/language/fallback resolution
  // works. A native-shell cold relaunch loads the base URL (no hash), so without
  // a deep link try the last book read on this device.
  const restoreOnce = (): void => {
    if (restored || catalog.books.get().length === 0) return;
    restored = true;
    void (getHashState().path ? restoreFromHash(true) : resumeLastLocation());
  };

  const retry = (): void => {
    const { path, lang, rendition, section } = location.get();
    if (path !== null) loadBody(path, lang, rendition, undefined, section);
  };

  return {
    location,
    chapter: chapter.shown,
    openFile,
    openChapter,
    retry,
    enterBook,
    openAudiobook,
    // On the native shell the held shelf snapshot covers the shelf's
    // re-composite; see reader/shelfTransition.ts for the ordering.
    backToLanding: () =>
      returnToShelf(
        {
          push: nativeNavPush,
          pop: nativeNavPop,
          ready: nativeNavReady,
          // Not the bare function: WebKit rejects it as a method of this object.
          frame: (cb) => void requestAnimationFrame(cb),
        },
        () => {
          writeHash(null, null, null, false);
          showShelf();
        },
      ),
    // The page and rendition stay.
    switchLang: (lang) => {
      const { path, rendition } = location.get();
      if (path === null) return;
      prefs.save(bookSlugOf(path), { lang });
      openFile(path, lang, rendition, "lang");
    },
    // In place, and remembered per book so re-opening it from the shelf lands in
    // the same mode.
    switchRendition: (kind) => {
      const { path, rendition } = location.get();
      if (path === null || kind === rendition) return;
      const slug = bookSlugOf(path);
      prefs.save(slug, { rendition: kind });
      if (kind === "audio") openAudiobook(slug, undefined, "rendition");
      else enterBook(slug, kind, "rendition");
    },
    followAudioChapter: (path) => {
      if (leaving()) return; // as in openFile
      const { lang, rendition } = location.get();
      move(path);
      chapter.clearUntranslated();
      const tokens = hashTokens(lang, rendition, bookOf(path));
      writeHash(path, tokens.lang, tokens.rendition, true);
    },
    applyLive: (path, lang, fileType, content) => {
      if (path === chapter.shown.get().owner?.path) chapter.applyLive(lang, fileType, content);
    },
    start: (env) => {
      uiLanguage = env.uiLanguage;
      prefs.load();
      // Persist the last reading location on THIS device whenever it changes;
      // clear it on the shelf.
      const persist = (): void => {
        const { path, lang, rendition } = location.get();
        writeResume(path === null ? null : { path, lang, rendition });
      };
      // A chapter that was not downloaded opens by itself once the server
      // answers again (landing, or paying for in-flight Wi-Fi), without a Retry
      // tap. Checked after the change that caused it has fully applied: opening
      // a chapter moves the location before it clears the last error.
      let stopped = false;
      const retryWhenReachable = (): void =>
        queueMicrotask(() => {
          if (!stopped && chapter.shown.get().error === "offline" && !offline.get()) retry();
        });
      // The app started without the stored library because it was slow to open. It
      // is there now, and may have what the reader waits for or was refused.
      const retryFromLibrary = (): void => {
        const { path, rendition } = location.get();
        const { content, error } = chapter.shown.get();
        if (replicaInUse.get() && path !== null && rendition !== "audio" && (error !== null || content === null)) retry();
      };
      const onPopState = (): void => void restoreFromHash(false);
      const stops = [
        warmRenderer(),
        location.subscribe(persist),
        location.subscribe(retryWhenReachable),
        chapter.shown.subscribe(retryWhenReachable),
        offline.subscribe(retryWhenReachable),
        catalog.books.subscribe(restoreOnce),
        replicaInUse.subscribe(retryFromLibrary),
      ];
      window.addEventListener("popstate", onPopState);
      persist();
      restoreOnce();
      return () => {
        stopped = true;
        window.removeEventListener("popstate", onPopState);
        for (const stop of stops) stop();
      };
    },
  };
}
