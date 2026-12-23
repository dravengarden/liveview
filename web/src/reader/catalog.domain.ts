import type { ProgressEntry } from "@/types/content.domain";

export const spineKey = (slug: string, rendition: string): string => `${slug}:${rendition}`;

/** A store updater that keeps the previous value when a revalidated response is
 *  structurally identical, so memoized shelf cards and progress meters do not
 *  re-render on every refresh that changed nothing. */
export function keepIfSame<T>(next: T): (prev: T) => T {
  return (prev) => {
    if (prev === next) return prev;
    try {
      return JSON.stringify(prev) === JSON.stringify(next) ? prev : next;
    } catch {
      return next;
    }
  };
}

/** Whether two recent-progress lists show the same positions. */
export function sameProgress(a: readonly ProgressEntry[], b: readonly ProgressEntry[]): boolean {
  return a.length === b.length &&
    a.every((p, i) => p.path === b[i]?.path && p.scroll === b[i]?.scroll);
}
