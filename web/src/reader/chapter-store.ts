import { flushSync } from "react-dom";
import { memoryStore, type ReadableStore } from "@/_store/store.domain.ts";
import { withLimit } from "@/boot.ts";
import { isLikelyOffline, readingOffline } from "@/connectivity";
import { fetchChapterResponse } from "@/contentLoad";
import { contentFetch } from "@/native-sync";
import { resolveFirstChapter } from "@/readerTree";
import type { FileType } from "@/types/content.domain";
import { type ChapterRequest, type ChapterState, NO_CHAPTER } from "./chapter.domain.ts";
import { openPublished } from "./published.ts";
import { loadChapter } from "./chapter.ts";

export interface ChapterStore {
  readonly shown: ReadableStore<ChapterState>;
  /** Load a chapter. `current` tells whether this request still owns the reader. */
  readonly load: (req: ChapterRequest, current: () => boolean, arrive?: () => void) => Promise<void>;
  /** Drop the shown chapter (back to the shelf). */
  readonly reset: () => void;
  readonly clearUntranslated: () => void;
  /** Apply a live server push if it is for the edition currently shown. */
  readonly applyLive: (lang: string, fileType: FileType, content: string) => void;
}

/** More than every wait on the way to a chapter together. Whatever has not
 *  answered by then, the reader is told and can try again. */
const CHAPTER_LIMIT_MS = 30_000;

/** Run a state swap inside a view transition where supported, so only the
 *  `lv-content` element cross-fades between chapters. */
function crossFade(apply: () => void): void {
  const doc = document as Document & {
    startViewTransition?: (cb: () => void) => { finished: Promise<void> };
  };
  const reduceMotion = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
  if (reduceMotion || typeof doc.startViewTransition !== "function") {
    apply();
    return;
  }
  // The new chapter must be in the DOM when the callback returns.
  const transition = doc.startViewTransition(() => flushSync(apply));
  // A newer navigation legitimately cancels the transition; do not report
  // the expected rejection.
  void transition.finished.catch(() => undefined);
}

/** The reader's chapter body. `redirect` re-enters navigation when a path is
 *  missing. */
export function createChapterStore(redirect: (req: ChapterRequest) => void): ChapterStore {
  const shown = memoryStore<ChapterState>(NO_CHAPTER);
  const patch = (next: Partial<ChapterState>): void =>
    shown.set((prev) => ({ ...prev, ...next }));
  // The edition actually shown, for matching live pushes.
  let shownLang = "";
  let release = (): void => undefined;

  return {
    shown,
    load: async (req, current, arrive) => {
      if (shown.get().error) patch({ error: null });
      const ready = await openPublished(req);
      if (!current()) {
        ready?.dispose();
        return;
      }
      arrive?.();
      if (ready) {
        release();
        release = ready.dispose;
        shownLang = req.lang;
        patch({ fileType: "markdown", content: ready.html, published: ready.page, untranslated: null });
        return;
      }
      const outcome = await loadChapter(req, {
        fetch: (url) =>
          withLimit(() => fetchChapterResponse(url, contentFetch, isLikelyOffline), CHAPTER_LIMIT_MS, "The chapter"),
        offline: readingOffline,
        firstChapter: resolveFirstChapter,
        current,
      });
      switch (outcome.kind) {
        case "stale":
          return;
        case "redirect":
          redirect({ ...req, path: outcome.path });
          return;
        case "error":
          console.error("Failed to load chapter:", req.path, outcome.error);
          patch({ error: outcome.error });
          return;
        case "loaded":
          shownLang = outcome.data.lang;
          crossFade(() => {
            if (!current()) return;
            release();
            patch({
              published: undefined,
              fileType: outcome.data.file_type,
              content: outcome.data.content,
              untranslated: outcome.untranslated,
            });
          });
      }
    },
    reset: () => { release(); patch({ content: null, published: undefined, untranslated: null }); },
    clearUntranslated: () => patch({ untranslated: null }),
    applyLive: (lang, fileType, content) => {
      if (lang === shownLang && !shown.get().published) patch({ fileType, content });
    },
  };
}
