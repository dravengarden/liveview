import { type RefObject, useLayoutEffect, useState } from "react";

/** px of width that comfortably fits the scrubber and the controls in one row. */
const ONE_ROW_MIN = 680;

/** Whether the transport fits one row, measured off its own width (the dock may
 *  be only the content column beside a desktop sidebar). The switch changes
 *  height, not width, so there is no feedback loop. */
export function useFitsOneRow(ref: RefObject<HTMLElement | null>): boolean {
  const [oneRow, setOneRow] = useState(false);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const measure = (): void => setOneRow(el.clientWidth >= ONE_ROW_MIN);
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [ref]);
  return oneRow;
}

/** Accumulated rotation of the two skip glyphs. Each tap adds a full turn, and
 *  the CSS transition animates it (iOS-style). */
export function useSkipTurns(): {
  readonly back: number;
  readonly forward: number;
  readonly turnBack: () => void;
  readonly turnForward: () => void;
} {
  const [back, setBack] = useState(0);
  const [forward, setForward] = useState(0);
  return {
    back,
    forward,
    turnBack: () => setBack((deg) => deg - 360),
    turnForward: () => setForward((deg) => deg + 360),
  };
}
