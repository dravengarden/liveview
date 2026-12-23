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
// written straight to the DOM, no React re-render per frame), the open/index
// plumbing in ./use-image-lightbox and the markup in ./image-lightbox.view.
// This frame joins them and has no layer suffix: its hooks run effects a View
// may not, and the reader's Connector could not import it as a Connector.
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

import { useTheme } from "@mui/material";
import { createPortal } from "react-dom";
import { type GalleryImage, ImageLightboxView } from "./image-lightbox.view.tsx";
import { useImageLightbox } from "./use-image-lightbox.ts";
import { useShellLabels } from "./use-shell-labels.ts";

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

export function ImageLightbox(
  { images, index, onIndex, onClose, plate = true, controlsBottom }: ImageLightboxProps,
): React.JSX.Element | null {
  const isDarkMode = useTheme().palette.mode === "dark";
  const labels = useShellLabels();
  const { shown, ...behaviour } = useImageLightbox({ images, index, onIndex, onClose });
  if (shown === null) {
    return null;
  }
  return createPortal(
    <ImageLightboxView
      {...behaviour}
      image={shown.image}
      index={shown.index}
      count={images.length}
      plate={plate}
      darkMode={isDarkMode}
      controlsBottom={controlsBottom}
      labels={labels}
      onClose={onClose}
    />,
    document.body,
  );
}
