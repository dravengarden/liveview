// BottomDock — the single owner of a surface's bottom edge.
//
// A dock stacks, in normal flow: a status strip, an accessory (e.g. a playback
// transport) and the surface's bar. One opaque container is the shared
// material behind all of them, so stacked rows never need matching frosted
// layers or per-row offsets. The dock measures itself once and publishes
//
//   --lv-dock-h   total bottom occlusion: its height plus any lift (keyboard)
//
// on its parent element, which scrollers and floating buttons inside the
// surface read for padding. The dock wraps the surface content so rows
// rendered deeper in it (the transport lives with the reader that owns its
// follow state) can portal into the dock's slots through DockPortal
// (bottom-dock.tsx).
//
// Overlays outside every surface (the update pill) read `--lv-dock-max-h` on
// the document root: the tallest currently laid-out dock. A retained but
// hidden surface measures 0 and does not count.

import { Box, type SxProps, type Theme } from "@mui/material";
import { type ReactNode, type Ref, type RefObject, useLayoutEffect, useRef, useState } from "react";
import { DockSlots } from "./dock-slots.ts";

export interface BottomDockViewProps {
  readonly dockRef: Ref<HTMLDivElement>;
  readonly stripRef: Ref<HTMLElement>;
  readonly accessoryRef: Ref<HTMLElement>;
  /** The surface's bar, rendered as the dock's last row. */
  readonly bar?: ReactNode;
  /** Bottom offset (a CSS length). */
  readonly lift: string;
  readonly sx?: SxProps<Theme> | undefined;
}

/** The dock's box: one opaque material behind its rows. */
export function BottomDockView(
  { dockRef, stripRef, accessoryRef, bar, lift, sx }: BottomDockViewProps,
): ReactNode {
  return (
    <Box
      ref={dockRef}
      data-lv-dock
      sx={[
        {
          position: "absolute",
          left: 0,
          right: 0,
          bottom: lift,
          zIndex: (t) => t.zIndex.appBar,
          display: "flex",
          flexDirection: "column",
          // The shared opaque material. No backdrop-filter: the reader and
          // shelf scroll underneath, and WebKit would re-rasterize them
          // every frame for a blur invisible at this opacity.
          bgcolor: "background.default",
        },
        ...(Array.isArray(sx) ? sx : [sx]),
      ]}
    >
      <Box ref={stripRef} data-lv-dock-slot="strip" sx={{ display: "contents" }} />
      <Box ref={accessoryRef} data-lv-dock-slot="accessory" sx={{ display: "contents" }} />
      {bar}
    </Box>
  );
}

// Heights of every mounted dock, for the root-level maximum.
const heights = new Map<symbol, number>();
function publishMax(): void {
  const max = Math.max(0, ...heights.values());
  document.documentElement.style.setProperty("--lv-dock-max-h", `${max}px`);
}

/** Publish the dock's occlusion on its host element and the root maximum. */
function usePublishedOcclusion(ref: RefObject<HTMLElement | null>, lift: string): void {
  useLayoutEffect(() => {
    const el = ref.current;
    const host = el?.parentElement;
    if (!el || !host) return undefined;
    const id = Symbol("dock");
    const publish = (): void => {
      const h = el.offsetHeight;
      host.style.setProperty("--lv-dock-h", `calc(${h}px + ${lift})`);
      heights.set(id, h);
      publishMax();
    };
    publish();
    const ro = new ResizeObserver(publish);
    ro.observe(el);
    return () => {
      ro.disconnect();
      heights.delete(id);
      publishMax();
      host.style.removeProperty("--lv-dock-h");
    };
  }, [lift, ref]);
}

export interface BottomDockProps {
  /** The surface's bar, rendered as the dock's last row. */
  readonly bar?: ReactNode;
  /** Extra bottom offset (a CSS length), e.g. the on-screen keyboard. It
   *  lifts the dock and counts toward the published occlusion. */
  readonly lift?: string;
  /** The surface content; it may portal rows into the dock. */
  readonly children?: ReactNode;
  readonly sx?: SxProps<Theme>;
}

export function BottomDock({ bar, lift = "0px", children, sx }: BottomDockProps): ReactNode {
  const ref = useRef<HTMLDivElement | null>(null);
  const [stripAnchor, setStripAnchor] = useState<HTMLElement | null>(null);
  const [accessoryAnchor, setAccessoryAnchor] = useState<HTMLElement | null>(null);

  usePublishedOcclusion(ref, lift);

  return (
    <DockSlots.Provider value={{ strip: stripAnchor, accessory: accessoryAnchor }}>
      {children}
      <BottomDockView
        dockRef={ref}
        stripRef={setStripAnchor}
        accessoryRef={setAccessoryAnchor}
        bar={bar}
        lift={lift}
        sx={sx}
      />
    </DockSlots.Provider>
  );
}
