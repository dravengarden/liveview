// ImageLightbox's behaviour: which image shows, stepping through the gallery,
// key shortcuts, the dismiss tap and the pointer gestures.

import { type RefObject, useCallback, useEffect, useRef } from "react";

import { haptic as fireHaptic } from "./haptics.ts";
import type { GalleryImage } from "./image-lightbox.view.tsx";
import { type LightboxGestures, useLightboxGestures } from "./image-lightbox-gestures.ts";

export interface ImageLightboxState extends LightboxGestures {
  readonly overlayRef: RefObject<HTMLDivElement | null>;
  readonly imgRef: RefObject<HTMLImageElement | null>;
  /** The open image, or null while the lightbox is closed. */
  readonly shown: { readonly image: GalleryImage; readonly index: number } | null;
  readonly canPrev: boolean;
  readonly canNext: boolean;
  readonly goPrev: () => void;
  readonly goNext: () => void;
}

export function useImageLightbox(
  { images, index, onIndex, onClose }: {
    readonly images: readonly GalleryImage[];
    readonly index: number | null;
    readonly onIndex: (index: number) => void;
    readonly onClose: () => void;
  },
): ImageLightboxState {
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
  const image = open ? images[index] : undefined;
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

  const gestures = useLightboxGestures({
    imgRef,
    overlayRef,
    open,
    src: image?.src ?? null,
    canPrev,
    canNext,
    goPrev,
    goNext,
    onClose,
  });

  // Key shortcuts while open. No body-scroll lock — see image-lightbox.frame.tsx.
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

  return {
    ...gestures,
    overlayRef,
    imgRef,
    shown: index !== null && image !== undefined ? { image, index } : null,
    canPrev,
    canNext,
    goPrev,
    goNext,
  };
}
