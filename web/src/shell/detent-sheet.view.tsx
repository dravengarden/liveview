// max-lines-per-function is disabled for THIS file only: the sheet is one
// surface whose WHY-dense comments (every non-obvious geometry choice is
// explained) push it past the cap while the markup stays lean.
// oxlint-disable max-lines, max-lines-per-function

// DetentSheetView — the scrim, the surface, its drag bar, body and footer. The
// container (detent-sheet.frame.tsx) decides when it exists; use-detent-sheet.ts moves
// it by writing styles straight to `sheetRef` / `scrimRef`.

import type { PointerEvent as ReactPointerEvent, ReactNode, Ref, TransitionEvent } from "react";
import { Box, Paper } from "@mui/material";
import { alpha } from "@mui/material/styles";

// The sheet sizes to its content but never taller than this fraction of the
// viewport, so a strip of dimmed page always stays beyond it (it reads as a
// sheet, not a full-page modal).
export const DETENT_SHEET_MAX_FRACTION = 0.88;
// Frosted surface tint opacity (composited UNDER the blur+saturate). Two very
// different needs share the same material, so they get different tints:
//   • thin `frosted` sheet  → see-through (you don't read a form THROUGH it).
//   • full-screen `cover`   → a primary READING surface, so it must stay legible
//     even when the blur does nothing. On iOS, backdrop-filter does NOT blur
//     separately-composited backdrop content (cards/images promoted to their own
//     layer punch through SHARP), so a thin cover tint over a failed blur leaves
//     the page fully legible under the sheet's own content — the reported
//     bleed-through bug. So the cover tint ALONE must occlude the page; the
//     blur+saturate are then just texture on top where they work. It must be
//     near-FULLY opaque, not merely high: high-contrast page content (black text
//     on a light shelf) stays a visible ghost until the tint hides ~98% of it —
//     0.9 leaves a ~10% sharp smudge on iOS (no blur to soften it). RE-LEARNED
//     2026-06-13: dropping the cover to 0.93/0.95 to "let the glass breathe" did
//     NOT read as frosted glass — over the composited reader iOS blurs nothing,
//     so the 5-7% became SHARP page text bleeding through (the exact lv-v95 bug,
//     not a soft wash). The platform CANNOT give see-through-and-blurred here, so
//     transparency is the wrong lever: the cover stays near-opaque (no bleed) and
//     the glass FEEL comes from the painted sheen (frostSheen) on top, not from
//     seeing the page. Back to 0.98/0.96. Light themes reveal page colour more,
//     so a touch higher there.
const FROSTED_TINT_LIGHT = 0.6;
const FROSTED_TINT_DARK = 0.54;
const COVER_TINT_LIGHT = 0.98;
const COVER_TINT_DARK = 0.96;
// Tint opacity for the frosted material, by theme mode and whether it's a cover.
const frostTint = (mode: "light" | "dark", isCover: boolean): number => {
  const dark = mode === "dark";
  if (isCover) {
    return dark ? COVER_TINT_DARK : COVER_TINT_LIGHT;
  }
  return dark ? FROSTED_TINT_DARK : FROSTED_TINT_LIGHT;
};
// A painted specular sheen over the frosted tint: a soft highlight brightest at
// the sheet's inner (revealed) edge, fading down over ~110px. This is what makes
// a milky tint read as a LIT pane of glass rather than flat paint — the detail
// real frosted glass and iOS UIVisualEffectView both have, and the thing CSS
// `backdrop-filter` cannot supply on iOS (it can't blur composited backdrops).
// It depends on NOTHING behind the sheet, so it looks identical over the reader,
// the bookshelf, or the keyboard — and costs zero legibility. Stronger in dark
// mode, where the flat-panel deadness was worst; gentle in light, where the
// surface is already airy. Composited OVER the alpha tint (which is the
// `bgcolor`), so the tint still shows through the gradient's transparent tail.
const frostSheen = (mode: "light" | "dark", isTop: boolean): string => {
  const edge = mode === "dark" ? "rgba(255, 255, 255, 0.10)" : "rgba(255, 255, 255, 0.45)";
  // Brightest at the sheet's INNER (revealed) edge — the top for a bottom sheet,
  // the bottom for a top (drawer) sheet — so the highlight sits where the glass
  // meets the page. 180deg points down (stop at top); 0deg points up (stop at
  // bottom).
  const dir = isTop ? "0deg" : "180deg";
  return `linear-gradient(${dir}, ${edge} 0%, rgba(255, 255, 255, 0) 110px)`;
};
// The sheet is a drawer-class overlay, so it sits in MUI's DRAWER band — above
// app chrome (banners z=10, AppBar 1100, MUI Drawer 1200) but BELOW the modal
// band (zIndex.modal = 1300). That ordering is load-bearing: MUI Menu / Select /
// Popover / Dialog all portal into the modal band, so a sheet at 1300+ OCCLUDES
// every popup opened from inside it (the long-standing "menu/dropdown opens
// behind the sheet" bug). Keeping the sheet < 1300 lets all those overlays
// render above it for free — no per-control z-index overrides needed anywhere.
const Z = 1250;
const SAFE_BOTTOM = "calc(16px + env(safe-area-inset-bottom, 0px))";
const SAFE_TOP = "env(safe-area-inset-top, 0px)";

// `cover` variant — a TRUE full-screen sheet: the frosted-glass layer fills the
// whole screen (`100dvh`, the DYNAMIC viewport, tracks the visible height under
// the iOS toolbar), and its CONTENT is padded down by the top safe-area inset so
// the grab handle + rows clear the notch / Dynamic Island while the glass itself
// bleeds under the status bar. Single full detent (flick down to dismiss — no
// medium peek). Capped + centred so it's edge-to-edge on a phone but a centred
// card on an iPad.
const COVER_HEIGHT = "100dvh";

export interface DetentSheetViewProps {
  readonly sheetRef: Ref<HTMLDivElement>;
  readonly scrimRef: Ref<HTMLDivElement>;
  readonly open: boolean;
  /** Retained while closed: hidden and inert instead of unmounted. */
  readonly keepMounted: boolean;
  /** Depth in the stack of open sheets, 0 = bottom-most. */
  readonly level: number;
  readonly ariaLabel?: string | undefined;
  readonly anchor: "top" | "bottom";
  /** Full-screen variant (bottom sheets only; implies `frosted`). */
  readonly cover: boolean;
  readonly frosted: boolean;
  readonly header?: ReactNode;
  readonly children: ReactNode;
  readonly footer?: ReactNode;
  readonly footerOverlay: boolean;
  /** Tap on the scrim. */
  readonly onDismiss: () => void;
  readonly onPointerDown: (event: ReactPointerEvent<HTMLDivElement>) => void;
  readonly onPointerMove: (event: ReactPointerEvent<HTMLDivElement>) => void;
  readonly onPointerUp: () => void;
  readonly onPointerCancel: () => void;
  readonly onTransitionEnd: (event: TransitionEvent<HTMLDivElement>) => void;
}

export function DetentSheetView({
  sheetRef,
  scrimRef,
  open,
  keepMounted,
  level,
  ariaLabel,
  anchor,
  cover,
  frosted,
  header,
  children,
  footer,
  footerOverlay,
  onDismiss,
  onPointerDown,
  onPointerMove,
  onPointerUp,
  onPointerCancel,
  onTransitionEnd,
}: DetentSheetViewProps): ReactNode {
  const isTop = anchor === "top";

  // The grab strip (handle pill) — on the sheet's INNER edge, draggable.
  const grabStrip = (
    <Box sx={{ display: "flex", justifyContent: "center", alignItems: "center", minHeight: 34, py: 0.75 }}>
      <Box sx={{ width: 56, height: 6, borderRadius: 3, bgcolor: "text.disabled" }} />
    </Box>
  );
  // The draggable bar: grab strip + header. For a top sheet it lives at the
  // BOTTOM edge with the handle below the header; for a bottom sheet at the top
  // with the handle above. touchAction:none so the browser doesn't claim the
  // gesture; header buttons stopPropagation so a tap acts.
  const dragBar = (
    <Box
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={onPointerCancel}
      onLostPointerCapture={onPointerCancel}
      sx={{ flexShrink: 0, touchAction: "none", cursor: "grab" }}
    >
      {isTop
        ? (
          <>
            {header}
            {grabStrip}
          </>
        )
        : (
          <>
            {grabStrip}
            {header}
          </>
        )}
    </Box>
  );

  // A top sheet clears the notch at its leading (top) edge; a bottom sheet pads
  // its trailing (bottom) edge when there's no footer.
  let bodyPb: number | string = 0;
  if (!isTop) {
    bodyPb = footer == null ? SAFE_BOTTOM : footerOverlay ? `calc(76px + ${SAFE_BOTTOM})` : 1;
  }
  const body = (
    <Box
      sx={{
        // basis:auto so the body takes its content height (the sheet fits
        // content); shrink:1 + minHeight:0 so it shrinks and scrolls only once
        // the content hits the sheet's maxHeight. A cover is a FIXED tall sheet,
        // so the body GROWS to fill it (flex:1) and scrolls within.
        flex: cover ? "1 1 auto" : "0 1 auto",
        minHeight: 0,
        overflowY: "auto",
        // iOS scroll perf: this scroller is nested under the sheet root, which
        // carries transform (translateY detent) + will-change + contain — an
        // ancestor combo that DEMOTES a nested overflow scroller off the
        // compositor onto the main thread, so flicking a long sheet (e.g.
        // Settings) drops frames. Give the scroller its OWN compositing layer +
        // momentum so iOS scrolls it async again. Touch only the scroller, never
        // the root's animation props (those drive the slide-in).
        WebkitOverflowScrolling: "touch",
        transform: "translateZ(0)",
        // Promotion is valuable only while this nested scroller is stationary.
        // DetentSheet marks its root during slide/drag motion so the entire
        // surface travels as one composited layer instead of a moving tree of
        // independently tiled layers. It is restored on transform transition-
        // end, preserving async momentum for long Settings / Contents lists.
        "[data-detent-moving] &": { transform: "none" },
        // No horizontal padding: the sheet doesn't impose a side gutter on its
        // content, so an edge-to-edge body (a full-width list, a chart) works.
        // Consumers that want a text gutter add their own px (BottomSheet does).
        pt: isTop ? SAFE_TOP : 0,
        pb: bodyPb,
      }}
    >
      {children}
    </Box>
  );

  // Per-level z so a later sheet stacks ABOVE earlier ones: scrim = z, surface =
  // z+1. Clamped to 24 levels (z ≤ 1298) so even a pathological stack stays under
  // MUI's modal band (1300) — a Menu/Select opened from a sheet must still float
  // above it.
  const z = Z + Math.min(level, 24) * 2;

  const surface = (
    <>
      {
        /* Scrim: dims the app, taps dismiss. Painted imperatively. Self-contained
          — it does NOT touch #root/body. */
      }
      <Box
        ref={scrimRef}
        aria-hidden
        onClick={onDismiss}
        sx={{ position: "fixed", inset: 0, bgcolor: "common.black", zIndex: z, opacity: 0, touchAction: "none" }}
      />
      {
        /* Cover backdrop: an OPAQUE background-coloured layer that fully hides the
          page behind a full-screen cover, so the frosted sheet's blur+saturate
          sample THIS smooth surface — not the page. That's the whole trick behind
          a clean frosted-glass cover: a flat backdrop can look like lit glass;
          over a dense, high-contrast page the same material otherwise bleeds
          SHARP text, because iOS won't blur the composited page. An opaque
          backdrop makes EVERY cover sample a uniform surface, so it reads as
          uniform glass and never bleeds — independent of whether iOS blurs.
          Cover-only (a content sheet shows a dimmed page strip by design). Fades
          in so the page doesn't pop. */
      }
      {cover && (
        <Box
          aria-hidden
          sx={{
            position: "fixed",
            inset: 0,
            zIndex: z,
            bgcolor: "background.default",
            pointerEvents: "none",
            "@keyframes cover-bg-in": { from: { opacity: 0 }, to: { opacity: 1 } },
            animation: "cover-bg-in 0.2s ease",
            "@media (prefers-reduced-motion: reduce)": { animation: "none" },
          }}
        />
      )}
      {
        /* Keyboard skirt (cover only): a frosted band filling the keyboard-occupied
          area BEHIND the on-screen keyboard. The cover ends at the keyboard's top
          (bottom:--kb-inset), so the keyboard's rounded top corners + the empty
          IME-candidate strip otherwise leak the sharp page through at the sheet's
          bottom edge. Painting the same frosted material there hides the leak. 0
          height (invisible) when there's no keyboard / `--kb-inset` is unset. */
      }
      {cover && (
        <Box
          aria-hidden
          sx={{
            position: "fixed",
            left: 0,
            right: 0,
            bottom: 0,
            // +24px so the skirt extends a touch PAST the keyboard's top edge:
            // the keyboard's rounded top corners would otherwise reveal a sliver of
            // the sharp page at the skirt/cover seam (bottom-left/right). The
            // overshoot sits BEHIND the cover's footer (z-order) + the keyboard, so
            // it's a harmless overlap, not a visible band.
            height: "calc(var(--kb-inset, 0px) + 24px)",
            zIndex: z + 1,
            pointerEvents: "none",
            // Skirt is cover-only → use the near-opaque cover tint so it matches
            // the cover surface as one continuous slab (cover is true here).
            bgcolor: "background.default",
          }}
        />
      )}
      {
        /* An elevated MUI Paper: its SHADOW reads as a layer floating above the
          dimmed page ("transient overlay, tap scrim to dismiss"). The surface is
          pinned to flat `background.paper` (backgroundImage:none below) NOT Paper's
          dark-mode elevation overlay, so the chrome matches the `background.paper`
          content consumers fill it with (the tint made the handle strip a lighter
          band — a two-tone bug). `square` drops the all-corner radius. */
      }
      <Paper
        ref={sheetRef}
        role="dialog"
        aria-modal="true"
        aria-label={ariaLabel}
        elevation={8}
        square
        onTransitionEnd={onTransitionEnd}
        sx={{
          position: "fixed",
          left: 0,
          right: 0,
          // A bottom COVER lifts above the on-screen keyboard via `--kb-inset` (set
          // by the host from visualViewport; 0px fallback when there's no keyboard or
          // the host doesn't track it). iOS never resizes the layout viewport for the
          // keyboard, so this var is the only signal — paired with the height shrink
          // below, the full-screen sheet fills exactly the area above the keyboard
          // and its footer/field stay visible. Non-cover sheets are content-height
          // and rise on their own, so they stay pinned at 0.
          ...(isTop ? { top: 0 } : { bottom: cover ? "var(--kb-inset, 0px)" : 0 }),
          // Cover: a true FULL-BLEED full-screen sheet — `left:0/right:0` above
          // already span the viewport, so no width cap (an earlier 720px cap left
          // a centred card with bare side gutters on an iPad — the reported bug).
          // Otherwise: content-driven height, capped so a scrim strip always shows.
          ...(cover
            ? {
              // Shrink by the keyboard inset so the sheet fills exactly the area
              // ABOVE the keyboard (paired with bottom:--kb-inset above). 0px
              // fallback → full 100dvh when the keyboard is down.
              height: `calc(${COVER_HEIGHT} - var(--kb-inset, 0px))`,
              maxHeight: `calc(${COVER_HEIGHT} - var(--kb-inset, 0px))`,
              // The glass bleeds to the very top; the content (grab handle + rows)
              // is pushed below the notch / Dynamic Island by the safe-area inset.
              pt: SAFE_TOP,
            }
            : { maxHeight: `${String(DETENT_SHEET_MAX_FRACTION * 100)}vh` }),
          zIndex: z + 1,
          willChange: "transform",
          contain: "layout paint",
          display: "flex",
          flexDirection: "column",
          // Flat background.paper (see the Paper comment) — drops the dark-mode
          // elevation overlay so chrome + content are one surface. The `frosted`
          // variant swaps it for a translucent 磨砂玻璃 material (same recipe as the
          // app bars): a milky tint over a heavy blur+saturate, so the page diffuses
          // through it. The `none` base (drop MUI's elevation overlay) is set in
          // each branch below so it appears exactly once; `frosted` replaces it
          // with the specular sheen.
          ...(frosted
            ? {
              // A thin `frosted` sheet stays see-through (frostTint). A full-screen
              // `cover` is a primary surface that must NEVER show the page: its own
              // pixels are FULLY opaque (background.default, alpha 1) so it can't
              // bleed regardless of the backdrop layer or whether iOS blurs — the
              // glass FEEL comes from the floating chrome, not from
              // any translucency (which on iOS = sharp page text over composited
              // content, the long-standing bug).
              bgcolor: (t) =>
                cover
                  ? t.palette.background.default
                  : alpha(t.palette.background.default, frostTint(t.palette.mode, false)),
              // A content-sized sheet gets a short edge sheen. A full-screen
              // cover must stay one continuous semantic surface: stretching the
              // same 110px highlight across its top made the safe-area/handle
              // region look like a mismatched grey header. Cover identity comes
              // from its opaque tint; keep its background flat and continuous.
              backgroundImage: (t) => cover ? "none" : frostSheen(t.palette.mode, isTop),
              // Blurring behind fully opaque pixels changes no visible colour
              // but creates an expensive full-screen offscreen render pass.
              backdropFilter: cover ? "none" : "blur(30px) saturate(200%)",
              WebkitBackdropFilter: cover ? "none" : "blur(30px) saturate(200%)",
            }
            : { bgcolor: "background.paper", backgroundImage: "none" }),
          // Round the inner (revealed) edge only — but a full-screen cover bleeds
          // to the screen edges, so it's square (rounded corners at the very top
          // would sit behind the status bar / island and just clip the glass).
          ...(!cover && isTop ? { borderBottomLeftRadius: 16, borderBottomRightRadius: 16 } : {}),
          ...(!cover && !isTop ? { borderTopLeftRadius: 16, borderTopRightRadius: 16 } : {}),
          outline: "none",
          // Pre-paint: offscreen until the open effect's first frame slides it in.
          transform: `translateY(${String(isTop ? -100 : 100)}vh)`,
        }}
      >
        {isTop
          ? (
            <>
              {body}
              {dragBar}
            </>
          )
          : (
            <>
              {dragBar}
              {body}
              {footer == null ? null : (
                <Box
                  sx={{
                    ...(footerOverlay
                      ? {
                        position: "absolute",
                        left: 0,
                        right: 0,
                        bottom: 0,
                        zIndex: 2,
                        pointerEvents: "none",
                        "& > *": { pointerEvents: "auto" },
                      }
                      : { flexShrink: 0 }),
                    display: "flex",
                    justifyContent: "center",
                    gap: 1,
                    px: 2,
                    // The circular dismiss island already has its own internal
                    // glass breathing room; a full 8px footer lead made it look
                    // detached from the final control. Keep a compact 4px seam.
                    pt: 0.5,
                    // A cover lifts itself above the keyboard (bottom:--kb-inset), so
                    // when the keyboard is up the home-indicator clearance is moot —
                    // collapse to a small gap above the keyboard; full SAFE_BOTTOM
                    // when it's down (or for non-cover sheets).
                    pb: cover ? `max(8px, calc(${SAFE_BOTTOM} - var(--kb-inset, 0px)))` : SAFE_BOTTOM,
                  }}
                >
                  {footer}
                </Box>
              )}
            </>
          )}
      </Paper>
    </>
  );
  return keepMounted
    ? (
      // Keep geometry while closed as well as React state: display:none still
      // makes WebKit lay out the entire settings surface on the opening frame.
      <Box
        inert={!open}
        aria-hidden={!open || undefined}
        sx={{ display: "contents", visibility: open ? "visible" : "hidden", pointerEvents: open ? "auto" : "none" }}
      >
        {surface}
      </Box>
    )
    : surface;
}
