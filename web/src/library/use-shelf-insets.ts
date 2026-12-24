import { type RefObject, useEffect, useRef } from "react";

type ElementRef<T extends HTMLElement> = RefObject<T | null>;

/** Publish the toolbar's height on the shelf region as `--lv-toolbar-h`. On
 *  the top tier the toolbar overlays the shelf's head and the scroller pads by
 *  it; on the bottom tier it is the dock's bar and covered by `--lv-dock-h`. */
export function useToolbarHeight(
  toolbarRef: ElementRef<HTMLElement>,
  regionRef: ElementRef<HTMLElement>,
): void {
  useEffect(() => {
    const toolbarEl = toolbarRef.current;
    const regionEl = regionRef.current;
    if (!toolbarEl || !regionEl) return;
    const publish = (): void => {
      const h = `${toolbarEl.offsetHeight}px`;
      regionEl.style.setProperty("--lv-toolbar-h", h);
    };
    publish();
    const ro = new ResizeObserver(publish);
    ro.observe(toolbarEl);
    return () => {
      ro.disconnect();
      regionEl.style.removeProperty("--lv-toolbar-h");
    };
  }, [toolbarRef, regionRef]);
}

/** Less than any on-screen keyboard, more than a bar that comes or goes. */
const KEYBOARD_MIN_PX = 120;

// Lift the bottom toolbar above the on-screen keyboard. The toolbar is an
// ABSOLUTE overlay pinned to the shelf bottom, so focusing the search input
// would otherwise leave the iOS keyboard covering it (input hidden while
// typing). Publish the keyboard's bottom overlap as `--lv-kb-inset` from the
// VisualViewport and offset the toolbar by it. Self-correcting vs the viewport
// `interactive-widget=resizes-content`: where the layout viewport already
// shrinks, innerHeight === visualViewport.height → 0, so no double-shift.
export function useKeyboardInset(
  regionRef: ElementRef<HTMLElement>,
  searchInputRef: ElementRef<HTMLInputElement>,
): void {
  // The visible size with the keyboard open; null until it is seen open.
  const openRef = useRef<{ width: number; height: number } | null>(null);
  useEffect(() => {
    const vv = globalThis.visualViewport;
    const regionEl = regionRef.current;
    if (!vv || !regionEl) return undefined;
    const apply = (): void => {
      // ONLY lift for a real on-screen keyboard — i.e. a focused text field.
      // Without this gate, a transient VisualViewport offset (the back-to-shelf
      // snapshot transition momentarily shifts the viewport) was read as a huge
      // "keyboard" inset and stuck with no event to reset it, floating the toolbar
      // mid-screen on return. No focus ⇒ no keyboard ⇒ inset 0 (toolbar at edge).
      const ae = document.activeElement;
      const editing = ae instanceof HTMLElement &&
        (ae.tagName === "INPUT" || ae.tagName === "TEXTAREA" ||
          ae.isContentEditable);
      const inset = editing
        ? Math.max(0, globalThis.innerHeight - vv.height - vv.offsetTop)
        : 0;
      regionEl.style.setProperty("--lv-kb-inset", `${inset}px`);
      // iOS can retract the keyboard without blurring the field (keyboard
      // dismissal while backgrounded, an external keyboard connecting, a
      // system sheet). The search would then stay in its focus-owned editing
      // mode — Sort/Filter hidden, a dead keyboard-dismiss button — with no
      // keyboard to type into. Leave that mode once a keyboard we saw open is
      // gone, which is when the visible height has grown back. The overlap with
      // the layout viewport only tells that it opened: WKWebView may shrink
      // innerHeight after the visual viewport, and the overlap is then 0 with
      // the keyboard still up. Blurring on that closed the search right after
      // the tap that opened it. offsetTop says nothing either; it also moves
      // when WebKit pans the field into view.
      const { width, height } = vv;
      const open = openRef.current;
      if (editing && globalThis.innerHeight - height > KEYBOARD_MIN_PX) {
        openRef.current = {
          width,
          height: open?.width === width ? Math.min(open.height, height) : height,
        };
      } else if (open) {
        if (editing && open.width !== width) {
          openRef.current = { width, height }; // turned with the keyboard open
        } else if (!editing || height - open.height > KEYBOARD_MIN_PX) {
          openRef.current = null;
          if (ae === searchInputRef.current) searchInputRef.current?.blur();
        }
      }
    };
    apply();
    vv.addEventListener("resize", apply);
    vv.addEventListener("scroll", apply);
    // Reset the instant the search field blurs (e.g. before navigating away), so
    // we never leave a stale lift behind for the return.
    document.addEventListener("focusout", apply);
    // Returning from the background may not resize the viewport again.
    document.addEventListener("visibilitychange", apply);
    return () => {
      document.removeEventListener("visibilitychange", apply);
      vv.removeEventListener("resize", apply);
      vv.removeEventListener("scroll", apply);
      document.removeEventListener("focusout", apply);
    };
  }, [regionRef, searchInputRef]);
}
