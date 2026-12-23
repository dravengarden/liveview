// One mounted contents pane: which folders are open, and keeping the focused
// chapter in view.

import { memoryStore } from "@/_store/store.domain.ts";
import { centerWithin, centredWithin, fullyVisibleWithin } from "@/scrollWithin";
import { allExpanded, folderPaths, type PaneInput, parentPaths } from "./contents.domain.ts";
import { createReactions, domHost } from "./dom-host.ts";
import type { ContentsPane } from "./reader.service.ts";

export function createContentsPane(): ContentsPane {
  const expanded = memoryStore<ReadonlySet<string>>(new Set());
  const effects = createReactions();
  let container: HTMLElement | null = null;
  let input: PaneInput = { tree: [], focusPath: null, persistent: true, expanded: expanded.get() };
  let previousFocus: string | null = null;
  let revealed: string | null = null;

  const openAround = (path: string): void => {
    const parents = parentPaths(input.tree, path);
    if (parents.length > 0) expanded.set((prev) => new Set([...prev, ...parents]));
  };
  const rowOf = (path: string): Element | null =>
    container?.querySelector(`[data-path="${CSS.escape(path)}"]`) ?? null;

  const revealFocus = (el: HTMLElement, { focusPath, persistent }: PaneInput): void => {
    if (!focusPath || revealed === focusPath) return;
    const row = rowOf(focusPath);
    // Until the pane is height-constrained and its rows are laid out, nothing
    // can be measured reliably; the resize observer below retries then.
    if (!row || el.scrollHeight <= el.clientHeight) return;
    if (persistent) {
      // The persistent pane is on screen: leave a visible row alone, else glide.
      revealed = focusPath;
      if (!fullyVisibleWithin(el, row)) centerWithin(el, row);
      return;
    }
    // The temporary drawer is usually closed when the chapter changes: jump the
    // row to the middle, and keep correcting while the list still settles (the
    // resize observer calls back) until it is centred or the reader takes over,
    // so the drawer opens centred on it.
    centerWithin(el, row, "instant");
    if (centredWithin(el, row)) revealed = focusPath;
  };

  const mount = domHost<HTMLElement, PaneInput>({
    update: (el, next) => {
      container = el;
      input = next;
      const { tree, focusPath, persistent } = next;
      effects.settle([
        {
          // Open the parent folders only when the focused chapter changes:
          // opening the contents of a long book lands on where you are instead
          // of its first chapter.
          on: [focusPath, tree],
          run: () => {
            if (focusPath && focusPath !== previousFocus && tree.length > 0) openAround(focusPath);
            previousFocus = focusPath;
          },
        },
        {
          // After the expansion above has rendered the row.
          on: [focusPath, persistent, tree, next.expanded],
          run: () => {
            const frame = requestAnimationFrame(() => revealFocus(el, next));
            return () => cancelAnimationFrame(frame);
          },
        },
        {
          on: [focusPath, persistent],
          run: () => {
            if (typeof ResizeObserver === "undefined") return undefined;
            const observer = new ResizeObserver(() => revealFocus(el, next));
            observer.observe(el);
            // The rows can finish laying out (folders animate open) after the
            // pane already has its size.
            if (el.firstElementChild) observer.observe(el.firstElementChild);
            // Once the reader touches the list, it is theirs: stop correcting.
            const yieldToReader = (): void => {
              revealed = focusPath;
            };
            const gestures = ["pointerdown", "wheel", "touchstart"] as const;
            for (const gesture of gestures) {
              el.addEventListener(gesture, yieldToReader, { passive: true });
            }
            return () => {
              observer.disconnect();
              for (const gesture of gestures) el.removeEventListener(gesture, yieldToReader);
            };
          },
        },
      ]);
    },
    unmount: () => {
      container = null;
      effects.dispose();
    },
  });

  return {
    expanded,
    mount,
    toggle: (path) =>
      expanded.set((prev) => {
        const next = new Set(prev);
        if (!next.delete(path)) next.add(path);
        return next;
      }),
    toggleAll: () =>
      expanded.set((prev) => new Set(allExpanded(input.tree, prev) ? [] : folderPaths(input.tree))),
    reveal: () => {
      const path = input.focusPath;
      if (!path || !container) return;
      openAround(path);
      // Scroll to the row after a short delay to allow the expansion animation.
      setTimeout(() => {
        const row = rowOf(path);
        if (container && row) centerWithin(container, row);
      }, 100);
    },
  };
}
