import { Box } from "@mui/material";
import type { ReactNode, Ref } from "react";

export interface FrameViewProps {
  /** The nav bar is at the bottom, so content reaches the top edge. */
  readonly navbarAtBottom: boolean;
  /** Attaches the "tap the status bar to scroll to top" gesture. */
  readonly statusBarTap: Ref<HTMLDivElement>;
  /** Connection and version banner, above everything so it spans the width and
   *  pushes the views down when shown. */
  readonly banner: ReactNode;
  /** The view stack (bookshelf + open book), in a positioned box that fills the
   *  rest of the screen. */
  readonly children: ReactNode;
}

/** The screen: a themed backdrop, what belongs to the top edge, and the views. */
export function FrameView(
  { navbarAtBottom, statusBarTap, banner, children }: FrameViewProps,
): ReactNode {
  return (
    // The persistent themed backdrop. Returning from a book unmounts the
    // NavShell + its ~900 markdown nodes in one commit; while reading,
    // `.markdown-body`'s own opaque background covers the viewport, so
    // without a themed colour here the bare body showed through for the
    // frame of the swap as a white flash. Painting background.default on
    // the always-mounted container means the swap happens over a stable,
    // theme-correct surface.
    <Box
      sx={{
        height: "100dvh",
        overflow: "hidden",
        display: "flex",
        flexDirection: "column",
        bgcolor: "background.default",
      }}
    >
      {
        /* iOS "tap the status bar to scroll to top" gesture. The app scrolls
           an inner overflow container, not the document/window, so the native
           gesture (which only drives the window's scroll view) does nothing
           here. An iPhone never gives this strip the tap: there the native shell
           reports it (StatusBarTapController.swift). Elsewhere, as in the
           installed web app, this invisible tap target spans the status-bar / notch strip
           (the safe-area top inset) and, when tapped, scrolls the page that is
           showing back to the top. It's exactly the inset tall, so off-notch (desktop) it's
           zero-height and catches nothing. Sits just above the app bar so it
           wins over the navbar's notch background, but below the modal sheets
           (settings / now-playing), whose own top strip stays interactive. */
      }
      <Box
        ref={statusBarTap}
        aria-hidden
        sx={{
          position: "fixed",
          top: 0,
          left: 0,
          right: 0,
          // Span the status-bar strip. On a notched phone the safe-area inset
          // (~47px) is plenty, but a no-notch iPad reports ~0 — leaving NOTHING
          // to tap (the reported "tapping the top does nothing"). Floor it to a
          // real status-bar height so the gesture works there too. ONLY in
          // bottom-navbar mode: in top-navbar mode a fixed strip at this zIndex
          // would shadow the navbar's top edge and eat its button taps. (Desktop
          // is top-navbar, inset 0 → 0-height, unaffected.)
          height: navbarAtBottom
            ? "max(env(safe-area-inset-top, 0px), 24px)"
            : "env(safe-area-inset-top, 0px)",
          zIndex: (t) => t.zIndex.appBar + 1,
          // The tap is wired with NATIVE pointer events (see
          // reader/status-bar-scroll.ts), NOT React onClick: iOS WKWebView doesn't reliably deliver a
          // synthetic click to this non-interactive div even with cursor:pointer,
          // so the gesture silently no-op'd. cursor:pointer stays as the desktop
          // hover affordance.
          cursor: "pointer",
        }}
      />
      {
        /* Static material strip under the iOS status-bar / Dynamic Island. In the
           native shell (and a standalone PWA) the reader runs full-height with
           the navbar at the bottom, so content scrolls UNDER the status bar. A
           near-opaque strip keeps system chrome legible while content scrolls
           underneath (the reader scrollers' matching ::before inset, in
           index.css, clears it at rest). `pointer-events:none` so the tap target above still works; only
           shown in bottom-navbar mode (top mode: the NavShell bar owns that
           edge); height collapses to 0 off-device, so it costs nothing there. */
      }
      {navbarAtBottom && (
        <Box
          aria-hidden
          data-lv-status-bar-material
          sx={{
            position: "fixed",
            top: 0,
            left: 0,
            right: 0,
            height: "env(safe-area-inset-top, 0px)",
            zIndex: (t) => t.zIndex.appBar,
            pointerEvents: "none",
            // Opaque and deliberately unblurred (a 6% tint still let shelf
            // titles ghost behind the clock). A fixed backdrop-filter
            // forces WKWebView to re-rasterize every frame of the scroller
            // underneath it, even though the result is barely visible.
            // The spatial Contents rail extends behind this fixed strip. A
            // physical WKWebView may keep the old compositor raster when only
            // a CSS variable repaints this layer, even though computed styles
            // already expose the new colour. Remove the fixed layer while the
            // drawer is open so the drawer and translated reader each paint
            // their own part of the safe area. Recreate it on close to retain
            // the original near-opaque reading material while scrolling.
            bgcolor: "background.default",
            "html[data-lv-spatial-drawer-open] &": {
              display: "none",
            },
          }}
        />
      )}
      {banner}
      <Box sx={{ position: "relative", flex: 1, minHeight: 0 }}>{children}</Box>
    </Box>
  );
}

/** The bookshelf's layer of the view stack. */
export function ShelfLayerView(
  { shown, children }: { readonly shown: boolean; readonly children: ReactNode },
): ReactNode {
  return (
    // Keep the bookshelf MOUNTED while a book is open so its inner
    // scroller retains scrollTop, but remove the hidden tree from layout
    // and paint entirely. opacity:0 was visually hidden yet left ~5,200
    // DOM nodes, hundreds of SVGs/shadows, and their WebKit backing-store
    // resources alive behind every reader page; that GPU/tile pressure
    // janked both reader scrolling and any full-screen sheet composite
    // on physical iOS. display:none preserves descendant scrollTop (the
    // nodes are not unmounted) without retaining those rendering costs.
    // On native iOS, nativeNavPop already holds the current-page snapshot
    // until the shelf has painted through double-rAF, so re-enabling the
    // shelf cannot flash. Desktop renders its content-visibility:auto
    // cards synchronously, with off-screen cards still skipped.
    <Box
      sx={{
        position: "absolute",
        inset: 0,
        display: shown ? "flex" : "none",
        flexDirection: "column",
      }}
    >
      {children}
    </Box>
  );
}
