import { type RefObject, useLayoutEffect, useRef } from "react";
import { useAudioTime } from "./audio-time.ts";

/** Drives the karaoke read-so-far wipe of the ACTIVE sentence through a CSS
 *  custom property on that one span. The sentence list itself never re-renders
 *  for the ~4 Hz clock; only this null-rendering component does. Render it after
 *  the list. */
export function ReadAlongWipe(
  { containerRef, currentIdx, sentences }: {
    readonly containerRef: RefObject<HTMLElement | null>;
    readonly currentIdx: number;
    /** Re-resolve the active span when the transcript (re)loads. */
    readonly sentences: readonly string[];
  },
): null {
  const { currentProgress } = useAudioTime(currentIdx >= 0);
  const activeRef = useRef<HTMLElement | null>(null);
  useLayoutEffect(() => {
    const previous = activeRef.current;
    activeRef.current = currentIdx < 0
      ? null
      : containerRef.current?.querySelector<HTMLElement>(
        `[data-sent="${currentIdx}"]`,
      ) ?? null;
    if (previous && previous !== activeRef.current) {
      previous.style.removeProperty("--lv-wipe");
    }
  }, [containerRef, currentIdx, sentences]);
  useLayoutEffect(() => {
    const el = activeRef.current;
    if (!el?.isConnected) return;
    el.style.setProperty(
      "--lv-wipe",
      `${Math.round(currentProgress * 1000) / 10}%`,
    );
  }, [currentProgress, currentIdx, sentences]);
  return null;
}
