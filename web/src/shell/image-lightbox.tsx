// ImageLightbox — a fullscreen image gallery with zoom + pan, driven by pointer
// events so one code path serves mouse, touch, and pen:
//
//   - wheel / pinch          → zoom toward the cursor / pinch midpoint (ANYWHERE
//                              over the backdrop, not just on the image)
//   - tap the image          → toggle zoom (in at the tap point, or back to fit)
//   - tap the backdrop        → close
//   - drag (zoomed in)       → pan
//   - drag sideways (at fit) → previous / next image
//   - drag down (at fit)     → swipe-to-dismiss, backdrop fades with distance
//   - ← / → arrows           → previous / next image
//   - Esc / ✕                → close
//
// Pointer events are bound to the OVERLAY (not the <img>), so every gesture
// works over the whole near-black backdrop; the dock bar stops propagation so a
// control tap isn't read as a dismiss.
//
// The gesture machinery lives in ./image-lightbox-gestures (imperative refs
// written straight to the DOM, no React re-render per frame) and the markup in
// ./image-lightbox.view; this file is the open/index plumbing.
//
// Document side effects, deliberately scoped: this DOES `createPortal` to
// document.body — a fullscreen lightbox must escape any transformed /
// `overflow:hidden` ancestor to cover the viewport, and portal alone appends a
// fixed node without touching body overflow or `#root`. It does NOT lock body
// scroll (no `document.body.style.overflow`): that mutation perturbs the iOS
// visual viewport, which a cross-origin portal host mirrors into the iframe
// height — the same flash the sheet primitives avoid. `touchAction: none` on the
// overlay + image blocks touch-scrolling the background instead.
//
// Business-free: presentational only. The caller owns the gallery array and the
// open/index state.

import { useCallback, useEffect, useRef } from "react";
import { createPortal } from "react-dom";
import { useTheme } from "@mui/material";
import { type GalleryImage, ImageLightboxView } from "./image-lightbox.view.tsx";
import { useLightboxGestures } from "./image-lightbox-gestures.ts";
import { haptic as fireHaptic } from "./haptics.ts";
import { useShellLabels } from "./shell-labels.tsx";

export type { GalleryImage } from "./image-lightbox.view.tsx";

export interface ImageLightboxProps {
  /** All zoomable images in the current context, in reading order. */
  images: GalleryImage[];
  /** Index of the open image, or `null` to keep the lightbox closed. */
  index: number | null;
  /** Request a different image (prev/next, swipe, arrow keys). */
  onIndex: (index: number) => void;
  onClose: () => void;
  /**
   * Paint a white plate (background + padding) behind the image. ON by default:
   * white-bg diagrams and transparent line art would glare or vanish on the
   * near-black backdrop, so docs/figure galleries want it. Set `false` for
   * arbitrary screenshots / photos (e.g. a chat transcript) where a white frame
   * looks wrong.
   */
  plate?: boolean;
  /**
   * Optional clearance below the control dock. Hosts with persistent bottom
   * chrome can lift the dock above it instead of visually colliding with that
   * chrome when the previewed image is itself an app screenshot.
   */
  controlsBottom?: number | string;
}

export function ImageLightbox(props: ImageLightboxProps): React.JSX.Element | null {
  const {
    images,
    index,
    onIndex,
    onClose,
    plate = true,
    controlsBottom,
  } = props;
  const isDarkMode = useTheme().palette.mode === "dark";
  const labels = useShellLabels();
  const overlayRef = useRef<HTMLDivElement>(null);
  const imgRef = useRef<HTMLImageElement>(null);

  const open = index !== null && index >= 0 && index < images.length;
  // Light tap when the lightbox DISMISSES — one central hook covering every close
  // path (backdrop tap, Esc, ✕, swipe-down, programmatic). Open is covered by the
  // thumbnail's own press. (Open isn't a custom MuiModal, so the global delegation
  // can't see its dismiss; this is the equivalent of DetentSheet's dismiss tap.)
  const wasOpen = useRef(false);
  useEffect(() => {
    if (wasOpen.current && !open) {
      fireHaptic("light");
    }
    wasOpen.current = open;
  }, [open]);
  const current = open && index !== null ? images[index] : undefined;
  const src = current?.src ?? null;
  const canPrev = open && index !== null && index > 0;
  const canNext = open && index !== null && index < images.length - 1;

  const goPrev = useCallback(() => {
    if (index !== null && index > 0) {
      onIndex(index - 1);
    }
  }, [index, onIndex]);
  const goNext = useCallback(() => {
    if (index !== null && index < images.length - 1) {
      onIndex(index + 1);
    }
  }, [index, images.length, onIndex]);

  const { onPointerDown, onPointerMove, onPointerEnd, onPointerCancel, onImageLoad, zoomBy } = useLightboxGestures({
    imgRef,
    overlayRef,
    open,
    src,
    canPrev,
    canNext,
    goPrev,
    goNext,
    onClose,
  });

  // Key shortcuts while open. No body-scroll lock — see the file header.
  useEffect(() => {
    if (!open) {
      return;
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        onClose();
      } else if (e.key === "ArrowLeft") {
        goPrev();
      } else if (e.key === "ArrowRight") {
        goNext();
      }
    };
    globalThis.addEventListener("keydown", onKey);
    return () => {
      globalThis.removeEventListener("keydown", onKey);
    };
  }, [open, onClose, goPrev, goNext]);

  if (!open || index === null || current === undefined) {
    return null;
  }

  return createPortal(
    <ImageLightboxView
      overlayRef={overlayRef}
      imgRef={imgRef}
      image={current}
      index={index}
      count={images.length}
      canPrev={canPrev}
      canNext={canNext}
      plate={plate}
      darkMode={isDarkMode}
      controlsBottom={controlsBottom}
      labels={labels}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerEnd={onPointerEnd}
      onPointerCancel={onPointerCancel}
      onImageLoad={onImageLoad}
      zoomBy={zoomBy}
      goPrev={goPrev}
      goNext={goNext}
      onClose={onClose}
    />,
    document.body,
  );
}
