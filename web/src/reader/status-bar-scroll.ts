// Scroll gestures owned by the app chrome: the bottom bar's jump-to-end and
// the iOS status-bar tap-to-top.

import { onNativeStatusBarTap } from "@/native-nav";
import { isAnyDetentSheetOpen } from "@/shell/detent-sheet-open.ts";

// Tap the BOTTOM nav bar's title to jump the reader to the BOTTOM (the bar sits
// at the bottom, so down-to-the-end is the spatially natural direction; the
// scroll-to-top FAB owns the other direction). The reader's scroll container is
// the one tagged `data-lv-scroller="reader"` (MarkdownArticle.view.tsx / audiobook-player.view.tsx);
// query it lazily so a chapter remount (which swaps the node) never leaves a
// stale ref.
export function scrollReaderBottom(): void {
  const el = document.querySelector<HTMLElement>('[data-lv-scroller="reader"]');
  el?.scrollTo({ top: el.scrollHeight, behavior: "smooth" });
}

/** Take a scroller back to its top, as the reader's own scroll: narration stops
 *  following, a position still to be restored is given up, the new one is saved. */
export function returnToTop(scroller: HTMLElement): void {
  if (scroller.scrollTop <= 0) return;
  // What each of them listens for. A script's scroll alone means the page moved itself.
  scroller.dispatchEvent(new WheelEvent("wheel", { bubbles: true, deltaY: -1 }));
  const still = matchMedia("(prefers-reduced-motion: reduce)").matches;
  scroller.scrollTo({ top: 0, behavior: still ? "instant" : "smooth" });
}

const scrolls = (el: HTMLElement): boolean =>
  el.scrollHeight > el.clientHeight && /^(auto|scroll)$/.test(getComputedStyle(el).overflowY);

/** The page a person looks at: around what is in the middle of the screen, the
 *  outermost element that scrolls. None while a sheet or a dialog is open. */
function pageInFront(): HTMLElement | null {
  const front = document.elementFromPoint(innerWidth / 2, innerHeight / 2);
  if (isAnyDetentSheetOpen() || front === null || front.closest("[role=dialog]")) return null;
  let page: HTMLElement | null = null;
  for (let el: Element | null = front; el !== null; el = el.parentElement) {
    if (el instanceof HTMLElement && scrolls(el)) page = el;
  }
  return page;
}

/** The strip and the native shell may both report the same tap. */
const SAME_TAP_MS = 500;
let tappedAt = -Infinity;

function scrollPageToTop(): void {
  const now = performance.now();
  if (now - tappedAt < SAME_TAP_MS) return;
  tappedAt = now;
  const page = pageInFront();
  if (page) returnToTop(page);
}

/** On an iPhone iOS keeps these taps for itself; the native shell passes them on. */
export function listenForStatusBarTap(): () => void {
  return onNativeStatusBarTap(scrollPageToTop);
}

// Wire the status-bar tap target (below) with NATIVE pointer events, not React
// onClick: iOS WKWebView (standalone PWA / Tauri shell) does NOT reliably
// deliver a synthetic `click` to a non-interactive div even with the
// cursor:pointer heuristic — the status-bar tap-to-top silently no-op'd there
// (the reported "tapping the top does nothing"). A real pointerdown→pointerup
// tap, slop-gated (the same recogniser the figure lightbox uses, which is
// verified to fire on iOS), is reliable.
export function statusBarTap(el: HTMLElement | null): void | (() => void) {
  if (el === null) return undefined;
  let startX = 0;
  let startY = 0;
  let startedAt = 0;
  let tap = false;
  const travel = (e: PointerEvent): number =>
    Math.hypot(e.clientX - startX, e.clientY - startY);
  const down = (e: PointerEvent): void => {
    startX = e.clientX;
    startY = e.clientY;
    startedAt = e.timeStamp;
    tap = true;
  };
  const move = (e: PointerEvent): void => {
    if (tap && travel(e) > 12) tap = false;
  };
  const up = (e: PointerEvent): void => {
    if (tap && e.timeStamp - startedAt <= 700 && travel(e) <= 12) {
      scrollPageToTop();
    }
    tap = false;
  };
  const cancel = (): void => {
    tap = false;
  };
  el.addEventListener("pointerdown", down);
  el.addEventListener("pointermove", move);
  el.addEventListener("pointerup", up);
  el.addEventListener("pointercancel", cancel);
  return () => {
    el.removeEventListener("pointerdown", down);
    el.removeEventListener("pointermove", move);
    el.removeEventListener("pointerup", up);
    el.removeEventListener("pointercancel", cancel);
  };
}
