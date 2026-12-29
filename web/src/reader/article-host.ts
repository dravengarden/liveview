// Everything the reader does to a chapter's DOM: third-party enrichment, the
// figure gallery, the placeholders of Interactive View fences, and the saved
// scroll position. The View renders the HTML and nothing else.

import type { Context } from "effect";
import { memoryStore } from "@/_store/store.domain.ts";
import { type ArticleInput, type Embed, type Figure, linkTarget } from "./article.domain.ts";
import { createReactions, domHost } from "./dom-host.ts";
import { enrichArticle, followRootTheme } from "./enrich.ts";
import { createChapterImages, wireFigures } from "./figures.ts";
import type { ReadAlong } from "./read-along.ts";
import { destination, remember, restorePlace, revealBlock, searchBlocks } from "./places.ts";
import { finishPainting, paintChapter, painting } from "./paint.ts";
import { insertPublished, mountPublished } from "./published.ts";
import { holdWakeLock } from "./wake-lock.ts";
import type { Article } from "./reader.service.ts";

export type ArticleHost = Context.Service.Shape<typeof Article>;

export interface ArticleDeps {
  readonly savedScroll: (path: string) => number | undefined;
  /** Told when a newer position from another device arrives for a chapter. */
  readonly watchPosition: (path: string, onArrive: () => void) => () => void;
  readonly saveScroll: (path: string, ratio: number) => void;
  /** `section` is the id of the heading that the link names. */
  readonly openChapter: (path: string, section?: string) => void;
  readonly readAlong: Pick<ReadAlong, "attach" | "following">;
}

const NO_EMBEDS: readonly Embed[] = [];
const NO_FIGURES: readonly Figure[] = [];
/** What a person scrolls with. */
const GESTURES = ["wheel", "touchmove", "pointerdown", "keydown"] as const;
/** The browser scrolls apart from this thread: a gesture may be on its way to the
 *  scroll offset for this long, and setting the offset meanwhile would undo it. */
const GESTURE_LANDS_MS = 150;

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
  let images = createChapterImages();
  let input: ArticleInput | null = null;
  // Bumped when the diagrams are drawn or the column changes width: they are
  // measured and collected again then.
  let drawing = 0;
  // The chapter whose text is on the page. The path changes first: until the next
  // text has loaded, scrolling moves the previous chapter's.
  let shown: { readonly path: string; readonly html: string } | null = null;
  // Showing a chapter is not reading it. Only a scroll away from where the page
  // was put is a position; `placed` is that place, or the last one saved.
  let flush: ((node: HTMLElement) => void) | undefined;
  let placed = 0;
  let moved = false;
  let unsaved = false;
  // While the position is being restored the content still settles, so only a
  // gesture tells the reader's scroll from the layout's.
  let restoring = false;
  let gestureAt = -Infinity;
  let restoredAt = -Infinity;
  const gestureUnderWay = (): boolean => Date.now() - gestureAt < GESTURE_LANDS_MS;
  let stopRestoring = (): void => undefined;

  const update = (
    el: HTMLElement,
    { html, fences, path, edition, section, narrated, published }: ArticleInput,
  ): void => {
    const startsAtTop = !moved && !unsaved && placed === 0 && !restoring;
    const root = published ? el.querySelector<HTMLElement>(".doc") : null;
    if (root && published) insertPublished(root, published, html);
    const attached = (): boolean => !root || (root.isConnected && el.contains(root));
    const staged = (): boolean => !!root && painting(root);
    const position = `lv.block:${edition.rendition}:${edition.lang}:${path}`;
    const find = (id: string): Element | null =>
      root ? destination(root, id) : document.getElementById(id);
    const redraw = (): void => {
      drawing += 1;
      if (scroller.current === el && input) update(el, input);
    };

    // Not the negative offset of a rubber band.
    const offset = (): number => Math.max(0, el.scrollTop);
    // Runs on scroll events, but reads the layout only until the reader has moved.
    const noteScroll = (): void => {
      if (unsaved || !attached() || scroller.current !== el || shown?.path !== path) return;
      if ((restoring && gestureAt <= restoredAt) || Math.abs(offset() - placed) <= 1) return;
      moved = true;
      unsaved = true;
      stopRestoring();
    };

    // The section that the link to this chapter named, until the reader moves on
    // from it. Null while the previous chapter's text is still on the page.
    const namedSection = (): Element | null =>
      section !== undefined && !moved && shown?.path === path
        ? find(section)
        : null;
    // Read-along owns the scroll while it is narrating this chapter and following.
    const followsVoice = (): boolean => narrated && deps.readAlong.following.get();

    // Put the page at that section, or at the saved position. Content height
    // settles asynchronously (syntax highlight, KaTeX, mermaid, images), so
    // re-apply a few times.
    const restore = (): void => {
      if (!attached()) return;
      stopRestoring();
      restoring = true;
      restoredAt = Date.now();
      unsaved = false;
      const apply = (): void => {
        const share = deps.savedScroll(path);
        // Layout can wait for the browser when both chapters start at zero.
        if (root && startsAtTop && section === undefined && share === undefined) {
          placed = 0;
          showProgress(0);
          return;
        }
        const heading = namedSection();
        if (heading) {
          heading.scrollIntoView({ behavior: "instant" });
          placed = offset();
          const max = el.scrollHeight - el.clientHeight;
          showProgress(max > 0 ? Math.min(1, placed / max) : 0);
          return;
        }

        const ratio = share ?? 0;
        if (!root || share === undefined || !restorePlace(root, el, position, ratio)) {
          const max = el.scrollHeight - el.clientHeight;
          el.scrollTop = max > 0 ? ratio * max : 0;
          if (root && share !== undefined && !staged()) remember(root, el, position, ratio);
        }
        placed = offset();
        showProgress(ratio);
      };
      // Unless the reader scrolls first.
      const timers: ReturnType<typeof setTimeout>[] = [];
      const later = (run: () => void, ms: number): void => {
        timers.push(setTimeout(() => {
          noteScroll();
          if (!restoring) return;
          if (gestureUnderWay()) later(run, GESTURE_LANDS_MS);
          else run();
        }, ms));
      };
      if (root) {
        apply();
        restoring = false;
        return;
      }
      later(apply, 250);
      later(apply, 600);
      later(() => {
        placed = offset();
        stopRestoring();
      }, 700);
      stopRestoring = () => {
        for (const timer of timers) clearTimeout(timer);
        restoring = false;
      };
      apply();
    };

    // Persist scroll position (as a 0..1 ratio, robust to reflow) once scrolling
    // has settled. The visual progress bar snaps to that saved value at the same
    // time, so it also does no work on display frames.
    const savePosition = (): void => {
      noteScroll();
      if (!unsaved || !attached() || staged() || scroller.current !== el || shown?.path !== path) return;
      const max = el.scrollHeight - el.clientHeight;
      if (max <= 0) return;
      placed = offset();
      unsaved = false;
      const ratio = Math.min(1, Math.max(0, el.scrollTop / max));
      showProgress(ratio);
      if (root) remember(root, el, position, ratio);
      deps.saveScroll(path, ratio);
    };

    effects.settle([
      {
        on: [published],
        run: () => root && published?.staged ? paintChapter(root, el, (before, after) => {
          // Settling content above a saved block is not reading progress.
          if (!unsaved && Math.abs(before - placed) <= 1) placed = after;
        }, () => {
          if (scroller.current !== el || !attached() || shown?.path !== path) return;
          noteScroll();
          if (unsaved) savePosition();
          else if (!moved && !(input?.narrated && deps.readAlong.following.get())) restore();
        }) : undefined,
      },
      // Keep the screen awake while a chapter is open — a reader may not touch
      // the screen for minutes.
      { on: [], run: holdWakeLock },
      { on: [], run: () => deps.readAlong.attach(el) },
      { on: [html, published], run: () => published ? mountPublished(el, published, path) : enrichArticle(el, redraw) },
      {
        on: [html, fences],
        run: () => {
          embeds.set(fences.flatMap((json, i) => {
            const element = el.querySelector<HTMLElement>(`[data-iv-slot="${i}"]`);
            return element ? [{ json, element }] : [];
          }));
        },
      },
      { on: [published], run: () => published ? undefined : followRootTheme(el, redraw) },
      {
        // As long as the text itself: a redraw must not load its images again.
        on: [html],
        run: () => {
          images = createChapterImages(edition);
          return images.dispose;
        },
      },
      {
        on: [html, path, drawing, published],
        run: () => {
          if (published) { figures.set(NO_FIGURES); return undefined; }
          const body = el.querySelector<HTMLElement>(".markdown-body");
          if (!body) return undefined;
          const { gallery, dispose } = wireFigures(body, path, images, openFigure.set);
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
        on: [path, published],
        run: () => {
          let timer: number | undefined;
          flush = (node) => {
            if (node !== root || !attached() || !unsaved) return;
            finishPainting(node);
            savePosition();
          };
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
          el.addEventListener("scroll", noteScroll, { passive: true });
          el.addEventListener(event, listener, { passive: true });
          return () => {
            el.removeEventListener("scroll", noteScroll);
            el.removeEventListener(event, listener);
            clearTimeout(timer);
            flush = undefined;
            if (!root) savePosition();
          };
        },
      },
      {
        on: [],
        run: () => {
          const onGesture = (): void => {
            gestureAt = Date.now();
          };
          for (const type of GESTURES) window.addEventListener(type, onGesture, { passive: true });
          return () => {
            for (const type of GESTURES) window.removeEventListener(type, onGesture);
          };
        },
      },
      {
        // The server may answer long after the chapter has opened. Its position
        // still counts while the reader has not moved, and never moves one who has.
        on: [path, published],
        run: () => {
          let timer: ReturnType<typeof setTimeout> | undefined;
          const arrive = (): void => {
            clearTimeout(timer);
            noteScroll();
            if (moved || shown?.path !== path) return;
            if (input?.narrated && deps.readAlong.following.get()) return;
            if (gestureUnderWay()) timer = setTimeout(arrive, GESTURE_LANDS_MS);
            else restore();
          };
          const stop = deps.watchPosition(path, arrive);
          return () => {
            stop();
            clearTimeout(timer);
          };
        },
      },
      {
        // Diagrams drawn above the section have pushed it away. Before the next
        // effect: a chapter that opens is placed there.
        on: [drawing],
        run: () => {
          if (!namedSection() || followsVoice() || gestureUnderWay()) return;
          noteScroll();
          if (!moved) restore();
        },
      },
      {
        // Restore the saved position when a document opens.
        on: [html, path, section, published],
        run: () => {
          if (shown?.path !== path && (published || shown?.html !== html)) {
            moved = false;
            unsaved = false;
            placed = root ? 0 : offset();
          }
          if (published || shown?.path === path || shown?.html !== html) shown = { path, html };
          // Read-along owns the scroll while it's narrating THIS chapter and
          // following: don't fight it by restoring a saved mid-chapter ratio.
          // When playback carries the view into a NEW chapter, the follow centres
          // its first spoken line, which clamps to the top — so the page lands at
          // the top instead of a stale saved position. A manual scroll flips
          // following off, after which a normal open restores again. Not an input
          // of this effect, so toggling follow never yanks a reader back.
          if (shown?.path === path && !followsVoice()) restore();
          return () => stopRestoring();
        },
      },
      {
        on: [path, published],
        run: () => {
          const onClick = (e: MouseEvent): void => {
            const href = (e.target as HTMLElement).closest("a")?.getAttribute("href");
            if (!href) return;
            const target = linkTarget(path, href);
            if (target.kind === "external") return;
            e.preventDefault();
            if (target.kind === "anchor") {
              tools?.removeAttribute("open");
              find(target.id)?.scrollIntoView({ behavior: staged() ? "instant" : "smooth" });
            } else if (target.kind === "chapter") {
              deps.openChapter(target.path, target.section);
            }
          };
          const tools = root && el.querySelector<HTMLDetailsElement>("[data-chapter-tools]");
          const search = (event: Event): void => {
            event.preventDefault();
            if (!root || !tools) return;
            const field = tools.querySelector("input");
            const notice = tools.querySelector("output");
            const hit = searchBlocks(root, field?.value ?? "");
            if (notice) notice.hidden = !!hit;
            if (!hit) return;
            tools.open = false;
            hit.scrollIntoView({ block: "center", behavior: staged() ? "instant" : "auto" });
          };
          tools?.addEventListener("submit", search);
          const match = (event: Event): void => {
            if (root && event.target instanceof Element) revealBlock(root, event.target);
          };
          el.addEventListener("click", onClick);
          root?.addEventListener("beforematch", match);
          return () => {
            el.removeEventListener("click", onClick);
            root?.removeEventListener("beforematch", match);
            tools?.removeEventListener("submit", search);
          };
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
        effects.dispose();
        shown = null;
        effects = createReactions();
        embeds.set(NO_EMBEDS);
        figures.set(NO_FIGURES);
        openFigure.set(null);
      },
    }),
    // React releases the keyed article before removing it. By the time the
    // surrounding scroller updates, it already holds the next chapter.
    mountDocument: (node) => node ? () => flush?.(node) : undefined,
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
