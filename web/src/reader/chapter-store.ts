import { flushSync } from "react-dom";
import { memoryStore, type ReadableStore } from "@/_store/store.domain.ts";
import { isLikelyOffline, readingOffline } from "@/connectivity";
import { fetchChapterResponse } from "@/contentLoad";
import { contentFetch } from "@/native-sync";
import { resolveFirstChapter } from "@/readerTree";
import type { FileType } from "@/types/content.domain";
import { type ChapterRequest, type ChapterState, NO_CHAPTER } from "./chapter.domain.ts";
import { loadChapter } from "./chapter.ts";

export interface ChapterStore {
  readonly shown: ReadableStore<ChapterState>;
  /** Load a chapter. `current` tells whether this request still owns the reader. */
  readonly load: (req: ChapterRequest, current: () => boolean) => Promise<void>;
  /** Drop the shown chapter (back to the shelf). */
  readonly reset: () => void;
  readonly clearUntranslated: () => void;
  /** Apply a live server push if it is for the edition currently shown. */
  readonly applyLive: (lang: string, fileType: FileType, content: string) => void;
}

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

  return {
    shown,
    load: async (req, current) => {
      patch({ error: null });
      const outcome = await loadChapter(req, {
        fetch: (url) => fetchChapterResponse(url, contentFetch, isLikelyOffline),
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
            patch({
              fileType: outcome.data.file_type,
              content: outcome.data.content,
              untranslated: outcome.untranslated,
            });
          });
      }
    },
    reset: () => patch({ content: null, untranslated: null }),
    clearUntranslated: () => patch({ untranslated: null }),
    applyLive: (lang, fileType, content) => {
      if (lang === shownLang) patch({ fileType, content });
    },
  };
}
