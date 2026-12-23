import { type RefObject, useCallback, useEffect, useRef, useState } from "react";
import { centerWithin } from "@/scrollWithin";

function centreSentence(container: HTMLElement | null, index: number): void {
  if (!container || index < 0) return;
  const el = container.querySelector<HTMLElement>(`[data-sent="${index}"]`);
  if (el) centerWithin(container, el);
}

/** Explicit follow of the spoken sentence: ON auto-scrolls it to the centre; a
 *  genuine user scroll GESTURE turns it OFF (we don't fight the reader), and the
 *  follow button / a sentence tap turns it back ON. Every function is stable. */
export function useFollowScroll(
  scrollRef: RefObject<HTMLElement | null>,
  currentIdx: number,
): {
  readonly following: boolean;
  readonly start: () => void;
  readonly cancel: () => void;
  /** Follow again and centre the spoken sentence at once. */
  readonly jumpToCurrent: () => void;
} {
  const [following, setFollowing] = useState(true);
  const currentIdxRef = useRef(currentIdx);
  currentIdxRef.current = currentIdx;

  // Auto-follow the spoken sentence while following is on.
  useEffect(() => {
    if (following) centreSentence(scrollRef.current, currentIdx);
  }, [scrollRef, currentIdx, following]);

  // RETURN FROM BACKGROUND = a re-entry: re-centre on the spoken line, ALWAYS.
  // iOS suspends the page JS while backgrounded, so the follow-scroll never ran
  // and the line drifted off-screen (the engine re-syncs the audio position on
  // the same event — player.tsx). A background round-trip is not an in-app
  // scroll-away, so force `following` back on and re-centre. Read the LIVE index
  // through a ref (a stale closure would target the pre-background sentence) and
  // defer one frame so currentIdx has re-synced and the page is laid out.
  useEffect(() => {
    const onVisible = (): void => {
      if (document.visibilityState !== "visible") return;
      setFollowing(true);
      requestAnimationFrame(() => centreSentence(scrollRef.current, currentIdxRef.current));
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => document.removeEventListener("visibilitychange", onVisible);
  }, [scrollRef]);

  const start = useCallback(() => setFollowing(true), []);
  const cancel = useCallback(() => setFollowing(false), []);
  const jumpToCurrent = useCallback(() => {
    setFollowing(true);
    centreSentence(scrollRef.current, currentIdxRef.current);
  }, [scrollRef]);
  return { following, start, cancel, jumpToCurrent };
}
