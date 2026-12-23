// DetentSheet — a content-sizing momentum sheet for mobile.
//
// Anchors to the bottom (slides up) by DEFAULT, or to the top (`anchor="top"`,
// slides down) for a nav drawer. The geometry, gesture and animation are
// identical either way — mirrored by a `sign` — so a top sheet gets the same
// finger-tracking drag, flick-to-dismiss and snap as the bottom one. The grab
// handle sits on the sheet's INNER edge (top edge for a bottom sheet, bottom
// edge for a top sheet); the corners round on that same edge.
//
// Initial height fits the CONTENT, not the viewport: the sheet is as tall as
// its rows (capped at MAX_FRACTION so a scrim strip always shows) and opens
// fully visible. A short sheet (a confirm, a two-row settings panel) is short —
// no wasted empty space, no janky full-page feel. Only when the content is tall
// enough to be worth a second stop (> PEEK_ENABLE_FRACTION of the viewport) does
// the sheet gain the medium "peek" detent below full; below that it has a single
// content-sized level (flick to dismiss). "Two levels by default; one level
// when the content is small."
//
// Self-contained overlay: it renders a fixed scrim + sheet INSIDE the caller's
// own tree and touches nothing else. Deliberately NOT a MUI Modal — a Modal
// mounts into document.body, locks body scroll, and sets aria-hidden on #root.
// When the app is embedded in a cross-origin iframe host (a portal), #root holds
// that hosted iframe; on iOS those document mutations perturb the visual
// viewport, which the host mirrors into the iframe height — so opening the sheet
// flashed the app behind it. This overlay has ZERO document-level side effects:
// no portal-to-body, no scroll lock, no attributes on #root or the iframe. That
// property is harmless for a standalone app and required when hosted in an
// iframe, so it is always safe.
//
// One opt-in exception: when `surfaceColor` is set, the sheet repaints the
// standalone status bar via `<meta theme-color>` so the top safe-area strip
// dims in lockstep with the scrim (and restores on close). That write is NOT a
// viewport-perturbing mutation (no reflow, no scroll lock, no #root/iframe
// attribute) and a cross-origin iframe's theme-color never reaches the host's
// status bar — only the top-level document's does. So it is effective only
// standalone and an inert no-op when hosted, which keeps the property above.
//
// Dependency-free on purpose: this is a shared package, so it must not drag an
// animation library into every consumer's bundle. The drag follows the finger
// via one rAF-coalesced style write per frame (no React render); the release
// settle (snap / dismiss / the open slide-in) rides a CSS transition. translateY
// only — a compositor property — with will-change + contain bounding the work to
// the sheet.
//
// Mobile only — the caller renders a centered dialog on desktop (see
// bottom-sheet.tsx), where a sheet and its drag handle read wrong on a wide
// pointer-driven screen.
//
// The motion lives in use-detent-sheet.ts, the markup in detent-sheet.view.tsx.
// This frame joins the two and has no layer suffix: the motion needs effects a
// View may not run (timers, Escape, the status-bar tint, the open stack), and a
// Connector could not be used inside the feature Connectors that open sheets.

import type { ReactNode } from "react";

import { DetentSheetView } from "./detent-sheet.view.tsx";
import { useDetentSheet } from "./use-detent-sheet.ts";

export interface DetentSheetProps {
  /** Retain expensive controls while closed; hidden sheets remain inert. */
  readonly keepMounted?: boolean | undefined;
  readonly open: boolean;
  readonly onClose: () => void;
  // `| undefined` (not just `?`) so a caller compiling with
  // exactOptionalPropertyTypes can pass an explicit undefined.
  readonly ariaLabel?: string | undefined;
  /** Which edge the sheet anchors to: "bottom" (slides up, default) or "top"
   *  (slides down — a nav drawer). */
  readonly anchor?: "top" | "bottom" | undefined;
  /** Allow a tall sheet to rest at the half-height peek detent. Disable this for
   *  navigation surfaces, where a half-open state obscures both the destination
   *  content and the navigation list. Default true. */
  readonly peekDetent?: boolean | undefined;
  /** The bar next to the grab handle (the drag affordance). Buttons in here
   *  should `stopPropagation` on pointerdown so a tap acts, not drags. */
  readonly header?: ReactNode;
  /** Scrollable body. */
  readonly children: ReactNode;
  /** Optional row pinned to the bottom (e.g. Save / Cancel), safe-area padded.
   *  Bottom-anchored sheets only. */
  readonly footer?: ReactNode;
  /** Float the footer over the scrolling body instead of reserving a solid row.
   *  The body keeps enough trailing clearance that its final content can still
   *  scroll above the controls. Bottom-anchored sheets only. */
  readonly footerOverlay?: boolean | undefined;
  /** Opaque surface colour (typically the theme's `background.paper`). When set,
   *  the standalone iOS/Android status bar is dimmed in lockstep with the scrim
   *  while open and restored on close — so the top safe-area strip stops reading
   *  as an undimmed band above the dimmed page. Omit to leave the status bar
   *  untouched (the historical zero-side-effect behaviour). Effective only
   *  standalone; an inert no-op when hosted in a cross-origin iframe (see
   *  header). */
  readonly surfaceColor?: string | undefined;
  /** Frosted-glass surface variant: the sheet becomes a translucent, blurred
   *  "磨砂玻璃" material (the page diffuses through it) instead of the solid
   *  `background.paper`, and the scrim lightens to match. Same recipe as the app
   *  bars (alpha tint + `blur(30px) saturate(200%)`). Default false = solid. */
  readonly frosted?: boolean | undefined;
  /** Cover variant: a near-full-screen frosted sheet (微信读书 / iOS pageSheet
   *  feel) — rises to leave a thin sliver of dimmed page at the top, single full
   *  detent (flick to dismiss, no peek), capped + centred on a tablet. Implies
   *  the frosted material. Bottom-anchored only. Default false. */
  readonly cover?: boolean | undefined;
  /** Fire a light haptic tap when the sheet opens. Inside a Tauri (iOS/Android)
   *  native shell this calls the real OS haptics plugin (UIImpactFeedbackGenerator
   *  on iOS); in a plain web/PWA context it degrades to navigator.vibrate (Android)
   *  and the iOS 17.4+ `<input type="checkbox" switch>` toggle trick. A silent
   *  no-op where unsupported. Default true. */
  readonly haptic?: boolean | undefined;
}

export function DetentSheet(
  {
    open,
    keepMounted = false,
    onClose,
    ariaLabel,
    anchor = "bottom",
    peekDetent = true,
    header,
    children,
    footer,
    footerOverlay = false,
    surfaceColor,
    frosted = false,
    cover = false,
    haptic = true,
  }: DetentSheetProps,
): ReactNode {
  // `cover` is a bottom-only variant and always uses the frosted material.
  const isCover = cover && anchor !== "top";
  const useFrost = frosted || isCover;
  const { dismiss, ...motion } = useDetentSheet({
    open,
    onClose,
    anchor,
    peekDetent,
    isCover,
    frosted: useFrost,
    surfaceColor,
    haptic,
  });

  // Dismiss settles before onClose. Retained settings controls stay hidden and
  // inert afterwards, avoiding another React mount on every reopening.
  if (!open && !keepMounted) {
    return null;
  }

  return (
    <DetentSheetView
      {...motion}
      onDismiss={dismiss}
      open={open}
      keepMounted={keepMounted}
      ariaLabel={ariaLabel}
      anchor={anchor}
      cover={isCover}
      frosted={useFrost}
      header={header}
      footer={footer}
      footerOverlay={footerOverlay}
    >
      {children}
    </DetentSheetView>
  );
}
