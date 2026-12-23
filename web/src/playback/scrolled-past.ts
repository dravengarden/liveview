import { type RefObject, useEffect, useRef, useState } from "react";

// ~1.5 screens: far enough that "back to top" is a real shortcut, not noise on
// a short page.
const SHOW_AFTER_PX = 700;

/** True once the scroller is far enough down to offer a way back to the top. */
export function useScrolledPast(scrollRef: RefObject<HTMLElement | null>): boolean {
  const [shown, setShown] = useState(false);
  const shownRef = useRef(false);
  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return undefined;
    const onScroll = (): void => {
      const next = el.scrollTop > SHOW_AFTER_PX;
      // Scroll can fire every display frame. Only the two threshold crossings
      // of a gesture may reach React.
      if (next === shownRef.current) return;
      shownRef.current = next;
      setShown(next);
    };
    onScroll(); // sync to the current position on mount
    el.addEventListener("scroll", onScroll, { passive: true });
    return () => el.removeEventListener("scroll", onScroll);
  }, [scrollRef]);
  return shown;
}
