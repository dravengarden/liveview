import {
  type RefObject,
  type UIEvent,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { firstBatch, nextBatch, PAGE_SIZE, rememberPosition } from "./paging.domain.ts";

export interface ShelfPosition {
  readonly scrollerRef: RefObject<HTMLDivElement | null>;
  /** Rows mounted now; grows to the page in batches. */
  readonly mounted: number;
  /** Rows the reader asked for. */
  readonly page: number;
  readonly showMore: () => void;
  readonly onScroll: (event: UIEvent<HTMLElement>) => void;
  /** The reader took over: stop restoring. */
  readonly onTakeOver: () => void;
}

/** Paging and scroll position of the shelf, kept per list: `positionKey` names
 *  the folder and discovery in effect, `total` is the length of its list. */
export function useShelfPosition(positionKey: string, total: number): ShelfPosition {
  const scrollerRef = useRef<HTMLDivElement>(null);
  const savedScroll = useRef(new Map<string, number>());
  const [pages, setPages] = useState<Record<string, number>>({});
  const page = pages[positionKey] ?? PAGE_SIZE;

  // Mount only a bounded batch per frame, including the cold first render.
  // Restore deep saved positions after all retained rows exist.
  const paintedRows = useRef({ key: "", limit: firstBatch });
  const [, advancePaint] = useState(0);
  if (paintedRows.current.key !== positionKey) {
    paintedRows.current = { key: positionKey, limit: firstBatch };
  }
  const wanted = Math.min(total, page);
  const mounted = Math.min(paintedRows.current.limit, wanted);
  useEffect(() => {
    if (mounted >= wanted) return;
    let second = 0;
    const first = requestAnimationFrame(() => {
      second = requestAnimationFrame(() => {
        if (paintedRows.current.key !== positionKey) return;
        paintedRows.current.limit = nextBatch(mounted, wanted);
        advancePaint((version) => version + 1);
      });
    });
    return () => {
      cancelAnimationFrame(first);
      cancelAnimationFrame(second);
    };
  }, [positionKey, mounted, wanted]);

  const pendingScroll = useRef<{ key: string; top: number } | null>(null);
  const previousPosition = useRef(positionKey);
  useLayoutEffect(() => {
    if (previousPosition.current !== positionKey) {
      previousPosition.current = positionKey;
      pendingScroll.current = {
        key: positionKey,
        top: savedScroll.current.get(positionKey) ?? 0,
      };
      scrollerRef.current?.scrollTo({ top: pendingScroll.current.top });
    }
    if (pendingScroll.current?.key === positionKey && mounted >= wanted) {
      scrollerRef.current?.scrollTo({ top: pendingScroll.current.top });
      pendingScroll.current = null;
    }
  }, [positionKey, mounted, wanted]);

  return {
    scrollerRef,
    mounted,
    page,
    showMore: () => setPages((current) => ({ ...current, [positionKey]: page + PAGE_SIZE })),
    onScroll: (event) => {
      if (pendingScroll.current?.key === positionKey) return;
      rememberPosition(savedScroll.current, positionKey, event.currentTarget.scrollTop);
    },
    onTakeOver: () => {
      pendingScroll.current = null;
    },
  };
}
