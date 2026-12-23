// Reveal the button once the reader has scrolled past ~1.5 screens — far enough
// that "back to top" is a real shortcut, not noise on a short page. The native
// iOS "tap the status bar" gesture never reaches a PWA's inner scroll container,
// so this explicit affordance is the reliable way back up.
const SHOW_AFTER_PX = 700;

/** Report whether `el` has scrolled past the reveal threshold: once now, then
 *  on every change. */
export function watchScrolledPast(
  el: HTMLElement,
  report: (past: boolean) => void,
): () => void {
  const shownRef: { current: boolean | undefined } = { current: undefined };
  const onScroll = (): void => {
    const next = el.scrollTop > SHOW_AFTER_PX;
    // Scroll can fire every display frame. Do not enqueue a React update when
    // the threshold state did not change; the FAB only needs two updates for
    // an entire gesture (entering/leaving the top region).
    if (next === shownRef.current) return;
    shownRef.current = next;
    report(next);
  };
  onScroll();
  el.addEventListener("scroll", onScroll, { passive: true });
  return () => el.removeEventListener("scroll", onScroll);
}
