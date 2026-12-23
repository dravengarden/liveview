// The lightbox's presentation: the near-black backdrop, the image and one bottom
// dock of controls. Gestures, keys and the portal live in image-lightbox.frame.tsx.

import type { PointerEvent as ReactPointerEvent, Ref } from "react";
import { Box, IconButton, SvgIcon } from "@mui/material";
import { FloatingActionIsland } from "./bottom-sheet.view.tsx";

export interface GalleryImage {
  src: string;
  alt: string;
  /**
   * The image is already theme-native — it was rendered/snapshotted for the
   * ACTIVE light/dark mode (e.g. a mermaid SVG the host re-renders on every
   * theme toggle). Such a figure must NOT get the dark-mode invert the plate
   * applies to fixed-colour line art (that would double-correct it — an
   * already-dark diagram flips back to light); the lightbox instead backs it
   * with a mode-matched plate (a subtle dark card in dark mode). Default false =
   * the fixed-colour behaviour (white plate, inverted in dark mode).
   */
  themed?: boolean;
}

export interface ImageLightboxViewProps {
  readonly overlayRef: Ref<HTMLDivElement>;
  readonly imgRef: Ref<HTMLImageElement>;
  readonly image: GalleryImage;
  /** Position of `image` in the gallery. */
  readonly index: number;
  /** Gallery size; a single image has no previous/next controls. */
  readonly count: number;
  readonly canPrev: boolean;
  readonly canNext: boolean;
  /** Paint a plate behind the image (see ImageLightboxProps.plate). */
  readonly plate: boolean;
  /** In dark mode a plated FIXED-colour figure (white-bg diagram / line art) goes
   *  dark-native via invert + hue-rotate — the same the in-page figure plate uses
   *  — so it reads identically enlarged instead of glaring white. */
  readonly darkMode: boolean;
  /** Clearance below the control dock; default is its own safe-area padding. */
  readonly controlsBottom?: number | string | undefined;
  readonly labels: {
    readonly imagePreview: string;
    readonly previousImage: string;
    readonly nextImage: string;
    readonly zoomIn: string;
    readonly zoomOut: string;
    readonly close: string;
  };
  readonly onPointerDown: (event: ReactPointerEvent<HTMLDivElement>) => void;
  readonly onPointerMove: (event: ReactPointerEvent<HTMLDivElement>) => void;
  readonly onPointerEnd: (event: ReactPointerEvent<HTMLDivElement>) => void;
  readonly onPointerCancel: (event: ReactPointerEvent<HTMLDivElement>) => void;
  readonly onImageLoad: () => void;
  readonly zoomBy: (factor: number) => void;
  readonly goPrev: () => void;
  readonly goNext: () => void;
  readonly onClose: () => void;
}

export function ImageLightboxView({
  overlayRef,
  imgRef,
  image,
  index,
  count,
  canPrev,
  canNext,
  plate,
  darkMode,
  controlsBottom,
  labels,
  onPointerDown,
  onPointerMove,
  onPointerEnd,
  onPointerCancel,
  onImageLoad,
  zoomBy,
  goPrev,
  goNext,
  onClose,
}: ImageLightboxViewProps): React.JSX.Element {
  // Per-image plate: a self-themed figure (mermaid) is already correct for the
  // mode, so it's never inverted and gets a mode-matched plate (a subtle dark
  // card in dark mode, white in light); a fixed-colour figure keeps the white
  // plate + dark-mode invert.
  const selfThemed = image.themed === true;
  const invertPlate = plate && !selfThemed && darkMode;
  let plateBg = "transparent";
  if (plate) {
    plateBg = selfThemed && darkMode ? "rgba(255, 255, 255, 0.06)" : "#ffffff";
  }
  const previousIcon = <ControlIcon path="M15.41 7.41 14 6l-6 6 6 6 1.41-1.41L10.83 12z" />;
  const nextIcon = <ControlIcon path="M10 6 8.59 7.41 13.17 12l-4.58 4.59L10 18l6-6z" />;
  const zoomOutIcon = <ControlIcon path="M19 13H5v-2h14z" />;
  const zoomInIcon = <ControlIcon path="M19 13h-6v6h-2v-6H5v-2h6V5h2v6h6z" />;
  const closeIcon = (
    <ControlIcon path="M18.3 5.71 16.89 4.3 12 9.17 7.11 4.3 5.7 5.71 10.59 10.6 5.7 15.49 7.11 16.9 12 12.01 16.89 16.9 18.3 15.49 13.41 10.6z" />
  );

  return (
    <Box
      ref={overlayRef}
      role="dialog"
      aria-modal="true"
      aria-label={labels.imagePreview}
      data-mobile-pager-modal="true"
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerEnd}
      onPointerCancel={onPointerCancel}
      onLostPointerCapture={onPointerCancel}
      sx={{
        position: "fixed",
        inset: 0,
        zIndex: 2000,
        // Frosted-dark-glass backdrop: FULLY opaque (no page text bleeds — over
        // the composited reader iOS won't blur it away, so transparency is off
        // the table), styled to read as a lit pane of glass rather than flat
        // black — a near-black surface + a soft top sheen + a blur/saturate that
        // frosts the thin edges around the grab handle / controls. Fade-in 0→1.
        backgroundColor: "#0b0b0e",
        backgroundImage: "radial-gradient(130% 90% at 50% 0%, rgba(255,255,255,0.06), rgba(255,255,255,0) 55%)",
        backdropFilter: "blur(28px) saturate(160%)",
        WebkitBackdropFilter: "blur(28px) saturate(160%)",
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        overflow: "hidden",
        touchAction: "none",
        "@keyframes shared-lightbox-in": {
          from: { opacity: 0 },
          to: { opacity: 1 },
        },
        animation: "shared-lightbox-in 0.18s ease",
        "@media (prefers-reduced-motion: reduce)": { animation: "none" },
      }}
    >
      <img
        ref={imgRef}
        src={image.src}
        alt={image.alt}
        onLoad={onImageLoad}
        draggable={false}
        style={{
          maxWidth: "100%",
          maxHeight: "100%",
          objectFit: "contain",
          touchAction: "none",
          userSelect: "none",
          WebkitUserSelect: "none",
          cursor: "zoom-out",
          // The plate (see `plate` prop): docs/figures need it so white-bg
          // diagrams don't glare and transparent line art doesn't vanish on the
          // near-black backdrop; photos/screenshots opt out. A self-themed figure
          // gets a mode-matched plate (subtle dark card in dark mode).
          backgroundColor: plateBg,
          padding: plate ? "0.5rem" : 0,
          borderRadius: "6px",
          boxSizing: "border-box",
          // Fixed-colour figures invert in dark mode (plate + art together, hues
          // preserved) to match the in-page plate; self-themed figures (mermaid)
          // are already mode-correct and must NOT be inverted.
          filter: invertPlate ? "invert(0.9) hue-rotate(180deg)" : undefined,
        }}
      />

      {
        /* One bottom dock holds every control, within the thumb's reach on a
          phone (and a single obvious cluster on desktop). Order mirrors how a
          hand sweeps the arc: navigate · zoom · close, split by hairlines so a
          reach for "next" doesn't fat-finger "close". A tap anywhere off the bar
          (image or backdrop) dismisses; Close, Esc, and swipe-down work too. The
          dock stops pointer propagation so a control tap isn't read as a tap-to-
          dismiss. */
      }
      <div
        style={{
          ...dockStyle,
          ...(controlsBottom === undefined ? {} : { bottom: controlsBottom, paddingBottom: 0 }),
        }}
        // Isolate the control bar from the overlay's pointer gestures — otherwise
        // a tap on a dock button would register as a backdrop tap and dismiss.
        onPointerDown={(e) => e.stopPropagation()}
        onPointerUp={(e) => e.stopPropagation()}
      >
        {image.alt ? <div style={captionStyle}>{image.alt}</div> : null}
        <Box
          sx={{
            // Three 44 px targets already consume 132 px before the flex gaps
            // and the island's own padding. The old 132 px single-image width
            // therefore clipped the outer controls against the glass rim. Keep
            // a real 12 px optical inset on both sides, and let the dock grow
            // with the root rem scale used by the controls. Galleries reserve
            // the same inset around their five controls and counter.
            width: count > 1 ? "max(308px, calc(16.5rem + 44px))" : "max(164px, calc(8.25rem + 32px))",
            maxWidth: "100%",
            pointerEvents: "auto",
          }}
        >
          <FloatingActionIsland maxWidth="100%" tone="dark">
            <Box sx={barSx}>
              {count > 1
                ? (
                  <>
                    <IconButton aria-label={labels.previousImage} onClick={goPrev} disabled={!canPrev} sx={ctrlBtnSx}>
                      {previousIcon}
                    </IconButton>
                    <Box component="span" sx={counterSx}>
                      {index + 1} / {count}
                    </Box>
                    <IconButton aria-label={labels.nextImage} onClick={goNext} disabled={!canNext} sx={ctrlBtnSx}>
                      {nextIcon}
                    </IconButton>
                  </>
                )
                : null}
              <IconButton aria-label={labels.zoomOut} onClick={() => zoomBy(1 / 1.5)} sx={ctrlBtnSx}>
                {zoomOutIcon}
              </IconButton>
              <IconButton aria-label={labels.zoomIn} onClick={() => zoomBy(1.5)} sx={ctrlBtnSx}>
                {zoomInIcon}
              </IconButton>
              <IconButton aria-label={labels.close} onClick={onClose} sx={ctrlBtnSx}>
                {closeIcon}
              </IconButton>
            </Box>
          </FloatingActionIsland>
        </Box>
      </div>
    </Box>
  );
}

// The control dock pinned to the bottom of the viewport. It spans the width and
// centres its children (caption above the bar), but is click-through
// (pointerEvents: none) so only the bar swallows taps — everywhere else falls to
// the image. Insets are floored on all four edges so the bar clears the iOS home
// indicator and landscape rounded corners (ui.md §7).
const dockStyle: React.CSSProperties = {
  position: "absolute",
  left: 0,
  right: 0,
  bottom: 0,
  zIndex: 1,
  display: "flex",
  flexDirection: "column",
  alignItems: "center",
  gap: 10,
  paddingBottom: "max(env(safe-area-inset-bottom, 0px), 16px)",
  paddingLeft: "max(env(safe-area-inset-left, 0px), 12px)",
  paddingRight: "max(env(safe-area-inset-right, 0px), 12px)",
  pointerEvents: "none",
};

// The controls share the same island geometry as mobile sheet actions, but the
// lightbox always requests its dark tone. The backdrop is near-black regardless
// of the reader theme, so inheriting a light/sepia island would create a glaring
// silver capsule with dark glyphs on this otherwise dark surface.
const barSx = {
  display: "flex",
  alignItems: "center",
  gap: 0.5,
  justifyContent: "center",
  minWidth: 0,
  // A fixed height clipped the rem-scaled 44 px targets above 100% global font
  // size. The island may grow, but never becomes shorter than its compact base.
  minHeight: 46,
} as const;

// Keep the iOS minimum target while letting the vector itself inherit Matrix's
// root `rem` scale. Real SVG icons share one optical box, unlike text glyphs
// whose baselines made − / + / ✕ appear at different heights.
const ctrlBtnSx: NonNullable<React.ComponentProps<typeof IconButton>["sx"]> = {
  flex: "0 0 auto",
  width: "max(44px, 2.75rem)",
  height: "max(44px, 2.75rem)",
  padding: 0,
  fontSize: "1rem",
  lineHeight: 1,
  color: "inherit",
  transition: "transform 160ms cubic-bezier(0.22, 1, 0.36, 1), background-color 160ms ease",
  "&:active": {
    transform: "scale(0.94)",
    backgroundColor: "rgba(255, 255, 255, 0.1)",
  },
  "&.Mui-disabled": { color: "rgba(255, 255, 255, 0.3)" },
};

const ctrlIconSx = {
  display: "block",
  fontSize: "1.5em",
} as const;

function ControlIcon({ path }: { readonly path: string }): React.JSX.Element {
  return (
    <SvgIcon sx={ctrlIconSx}>
      <path d={path} />
    </SvgIcon>
  );
}

const counterSx = {
  flex: "0 0 auto",
  padding: "0 0.375rem",
  color: "inherit",
  fontSize: "0.8125rem",
  fontVariantNumeric: "tabular-nums",
  whiteSpace: "nowrap",
  userSelect: "none",
} as const;

const captionStyle: React.CSSProperties = {
  maxWidth: "min(90vw, 680px)",
  padding: "4px 12px",
  borderRadius: 999,
  background: "rgba(0, 0, 0, 0.55)",
  backdropFilter: "blur(8px)",
  WebkitBackdropFilter: "blur(8px)",
  color: "#fff",
  fontSize: 13,
  lineHeight: 1.4,
  textAlign: "center",
  whiteSpace: "nowrap",
  overflow: "hidden",
  textOverflow: "ellipsis",
  pointerEvents: "none",
};
