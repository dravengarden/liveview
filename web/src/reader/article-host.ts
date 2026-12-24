// Everything the reader does to a chapter's DOM: third-party enrichment, the
// figure gallery, the placeholders of Interactive View fences, and the saved
// scroll position. The View renders the HTML and nothing else.

import type { Context } from "effect";
import { memoryStore } from "@/_store/store.domain.ts";
import { type ArticleInput, type Embed, type Figure, linkTarget } from "./article.domain.ts";
import { createReactions, domHost } from "./dom-host.ts";
import { enrichArticle, followRootTheme } from "./enrich.ts";
import { wireFigures } from "./figures.ts";
import type { ReadAlong } from "./read-along.ts";
import { holdWakeLock } from "./wake-lock.ts";
import type { Article } from "./reader.service.ts";

export type ArticleHost = Context.Service.Shape<typeof Article>;

export interface ArticleDeps {
  readonly savedScroll: (path: string) => number | undefined;
  readonly saveScroll: (path: string, ratio: number) => void;
  readonly openChapter: (path: string) => void;
  readonly readAlong: Pick<ReadAlong, "attach" | "following">;
}

const NO_EMBEDS: readonly Embed[] = [];
const NO_FIGURES: readonly Figure[] = [];

export function createArticleHost(deps: ArticleDeps): ArticleHost {
  const embeds = memoryStore(NO_EMBEDS);
  const figures = memoryStore(NO_FIGURES);
  const openFigure = memoryStore<number | null>(null);
  const scroller: { current: HTMLElement | null } = { current: null };
  let progress: HTMLElement | null = null;
  const showProgress = (ratio: number): void => {
    if (progress) progress.style.transform = `scaleX(${ratio})`;
  };

  let effects = createReactions();
  let input: ArticleInput | null = null;
  // Bumped when the diagrams are drawn or the column changes width: they are
  // measured and collected again then.
  let drawing = 0;
  // Suppresses saving while we programmatically restore the position, so
  // restoring doesn't immediately overwrite the saved value with itself.
  let restoring = false;

  const update = (el: HTMLElement, { html, fences, path, narrated }: ArticleInput): void => {
    const redraw = (): void => {
      drawing += 1;
      if (scroller.current === el && input) update(el, input);
    };

    // Persist scroll position (as a 0..1 ratio, robust to reflow) once scrolling
    // has settled. The visual progress bar snaps to that saved value at the same
    // time, so it also does no work on display frames.
    const savePosition = (): void => {
      if (restoring || scroller.current !== el) return;
      const max = el.scrollHeight - el.clientHeight;
      if (max <= 0) return;
      const ratio = Math.min(1, Math.max(0, el.scrollTop / max));
      showProgress(ratio);
      deps.saveScroll(path, ratio);
    };

    effects.settle([
      // Keep the screen awake while a chapter is open — a reader may not touch
      // the screen for minutes.
      { on: [], run: holdWakeLock },
      { on: [], run: () => deps.readAlong.attach(el) },
      { on: [html], run: () => enrichArticle(el, redraw) },
      {
        on: [html, fences],
        run: () => {
          embeds.set(fences.flatMap((json, i) => {
            const element = el.querySelector<HTMLElement>(`[data-iv-slot="${i}"]`);
            return element ? [{ json, element }] : [];
          }));
        },
      },
      { on: [], run: () => followRootTheme(el, redraw) },
      {
        on: [html, path, drawing],
        run: () => {
          const body = el.querySelector<HTMLElement>(".markdown-body");
          if (!body) return undefined;
          const { gallery, dispose } = wireFigures(body, path, openFigure.set);
          figures.set(gallery);
          return dispose;
        },
      },
      {
        // Re-fit diagrams on viewport change (window resize / iPad rotate),
        // coalesced to one frame per burst.
        on: [],
        run: () => {
          let frame = 0;
          const onResize = (): void => {
            cancelAnimationFrame(frame);
            frame = requestAnimationFrame(redraw);
          };
          window.addEventListener("resize", onResize);
          return () => {
            window.removeEventListener("resize", onResize);
            cancelAnimationFrame(frame);
          };
        },
      },
      {
        // Progress persistence is deliberately NOT part of the display-frame
        // path: modern WebKit emits `scrollend`, so the hot scroll path stays
        // entirely native. Older engines get a small trailing debounce.
        on: [path],
        run: () => {
          let timer: number | undefined;
          const fallbackScroll = (): void => {
            clearTimeout(timer);
            timer = window.setTimeout(savePosition, 180);
          };
          // Reflect.has avoids TypeScript narrowing the legacy branch to `never`
          // now that its DOM library declares onscrollend on every HTMLElement.
          const settles = Reflect.has(el, "onscrollend");
          const [event, listener] = settles
            ? ["scrollend", savePosition] as const
            : ["scroll", fallbackScroll] as const;
          el.addEventListener(event, listener, { passive: true });
          return () => {
            el.removeEventListener(event, listener);
            clearTimeout(timer);
            savePosition();
          };
        },
      },
      {
        // Restore the saved position when a document opens. Content height
        // settles asynchronously (syntax highlight, KaTeX, mermaid, images), so
        // re-apply a few times.
        on: [html, path],
        run: () => {
          // Read-along owns the scroll while it's narrating THIS chapter and
          // following: don't fight it by restoring a saved mid-chapter ratio.
          // When playback carries the view into a NEW chapter, the follow centres
          // its first spoken line, which clamps to the top — so the page lands at
          // the top instead of a stale saved position. A manual scroll flips
          // following off, after which a normal open restores again. Not an input
          // of this effect, so toggling follow never yanks a reader back.
          if (narrated && deps.readAlong.following.get()) return undefined;
          restoring = true;
          const apply = (): void => {
            // Read each time: the server's row may come just after the chapter.
            const ratio = deps.savedScroll(path) ?? 0;
            const max = el.scrollHeight - el.clientHeight;
            el.scrollTop = max > 0 ? ratio * max : 0;
            showProgress(ratio);
          };
          apply();
          const again = [setTimeout(apply, 250), setTimeout(apply, 600)];
          const done = setTimeout(() => {
            restoring = false;
          }, 700);
          return () => {
            for (const timer of [...again, done]) clearTimeout(timer);
          };
        },
      },
      {
        on: [path],
        run: () => {
          const onClick = (e: MouseEvent): void => {
            const href = (e.target as HTMLElement).closest("a")?.getAttribute("href");
            if (!href) return;
            const target = linkTarget(path, href);
            if (target.kind === "external") return;
            e.preventDefault();
            if (target.kind === "anchor") {
              document.getElementById(target.id)?.scrollIntoView({ behavior: "smooth" });
            } else if (target.kind === "chapter") {
              deps.openChapter(target.path);
            }
          };
          el.addEventListener("click", onClick);
          return () => el.removeEventListener("click", onClick);
        },
      },
    ]);
  };

  return {
    mount: domHost<HTMLElement, ArticleInput>({
      update: (el, next) => {
        scroller.current = el;
        input = next;
        update(el, next);
      },
      unmount: () => {
        // The element is gone: its scroll offset no longer means anything, so
        // clear it before the effects' cleanup would save it.
        scroller.current = null;
        input = null;
        restoring = false;
        effects.dispose();
        effects = createReactions();
        embeds.set(NO_EMBEDS);
        figures.set(NO_FIGURES);
        openFigure.set(null);
      },
    }),
    mountProgress: (el) => {
      progress = el;
      return () => {
        progress = null;
      };
    },
    scroller,
    embeds,
    figures,
    openFigure,
  };
}
