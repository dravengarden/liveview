// max-lines + max-lines-per-function are disabled for THIS file only: it's the
// most gesture/animation-dense hook here — a single cohesive state machine whose
// WHY-dense comments (every non-obvious geometry/gesture choice is explained)
// push it past both caps while the executable code stays lean.
// oxlint-disable max-lines, max-lines-per-function

// The motion of a DetentSheet: geometry, detents, the finger-tracking drag, the
// settle/dismiss animation, the open stack, Escape and the status-bar tint.

import {
  type PointerEvent as ReactPointerEvent,
  type RefObject,
  type TransitionEvent,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { isTopmostDetentSheet, markDetentSheetOpen } from "./detent-sheet-open.ts";
import { DETENT_SHEET_MAX_FRACTION } from "./detent-sheet.view.tsx";
import { haptic as fireHaptic } from "./haptics.ts";

// The medium "peek" detent, as a fraction of the viewport.
const PEEK_FRACTION = 0.5;
// Add the peek detent only when the content-fit sheet is at least this tall
// (fraction of viewport). Below it the gap to the 0.5 peek is too small to be a
// distinct stop, so the sheet stays single-level (a confirm/short panel just
// fits its content). 0.66 ≈ keep ≥0.16vh of travel between peek and full.
const PEEK_ENABLE_FRACTION = 0.66;

// Release velocity (px/ms) projects this far forward to choose the detent; a
// flick toward hidden faster than this dismisses instead of snapping.
const PROJECTION_MS = 110;
const FLICK_DISMISS = 0.55;
// Settle duration + easing for snap / dismiss / open. An ease-out curve that
// reads as a snappy, lightly-damped spring without a physics library.
const SETTLE_MS = 320;
const SETTLE_EASE = "cubic-bezier(0.22, 1, 0.36, 1)";
// Scrim darkens as the sheet rises (0 closed → this at full).
const SCRIM_MAX = 0.45;
// The `frosted` variant uses a much LIGHTER scrim: the translucent frosted
// surface diffuses the page behind it, so a heavy black scrim would just mud the
// glass — the lighter dim lets content read THROUGH the material (the iOS sheet
// look) while still signalling "tap outside to dismiss".
const FROSTED_SCRIM_MAX = 0.22;
// A `cover` fills the screen, so its scrim is entirely BEHIND the sheet (no
// visible dim strip, dismiss is the grab-flick not a tap-outside) — and any dim
// makes the glass body DARKER than the bg-coloured app chrome (AppBar) showing
// through the sheet's top, which reads as a brightness band under the status bar.
// Near-zero keeps the whole sheet at the page's own brightness, so the top blends
// into the (bg) status bar and the chat reads brightly through the glass.
const COVER_SCRIM_MAX = 0.03;
const clamp = (v: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, v));

// Composite an opaque `#rgb` / `#rrggbb` base UNDER black at `dim` (0..1) →
// the colour the status bar should show so it visually matches the page scrim
// (black @ dim painted over the same base). Returns the input unchanged if it
// isn't a hex colour, so a non-hex `surfaceColor` degrades to "no dim".
function dimHex(base: string, dim: number): string {
  const hex = base.trim().replace(/^#/u, "");
  const full = hex.length === 3 ? [...hex].map((c) => c + c).join("") : hex;
  if (full.length !== 6 || /[^0-9a-f]/iu.test(full)) {
    return base;
  }
  const f = 1 - clamp(dim, 0, 1);
  const ch = (i: number): string =>
    Math.round(Number.parseInt(full.slice(i, i + 2), 16) * f)
      .toString(16)
      .padStart(2, "0");
  return `#${ch(0)}${ch(2)}${ch(4)}`;
}

// The single document-level write this overlay permits (see header): repaint the
// standalone status bar. The native shell draws this scrim beneath its
// transparent status bar already; changing theme-color there additionally
// invalidates WebKit's native surface during the transition. Permanent theme
// changes remain owned by settings/page-style.ts. Standalone PWAs replace the node: they
// frequently ignore an in-place attribute change but re-read a
// freshly-inserted node. This matches each app's own theme-color writer (here
// settings/page-style.ts), so a sheet's dim/restore and a runtime theme switch
// agree on the mechanism — the sheet's restore-on-close (the page surface) then
// reliably lands the post-switch colour instead of leaving it stuck. No-op-safe
// when no meta exists (we just append one).
function setStatusBarColor(color: string): void {
  if ("__TAURI_INTERNALS__" in globalThis) return;
  const { head } = globalThis.document;
  if (!head) {
    return;
  }
  for (const m of head.querySelectorAll('meta[name="theme-color"]')) {
    m.remove();
  }
  const meta = globalThis.document.createElement("meta");
  meta.setAttribute("name", "theme-color");
  meta.setAttribute("content", color);
  head.append(meta);
}

// Scrim opacity for a given translateY — the exact value `paint` writes to the
// scrim, factored out so the status-bar tint can be kept in lockstep with it.
// |y| because the hidden direction is signed (down for a top sheet).
function scrimOpacityAt(y: number, closedPx: number, max: number): number {
  return closedPx > 0 ? clamp((closedPx - Math.abs(y)) / closedPx, 0, 1) * max : 0;
}

// Haptic tap on open is delegated to the shared `haptic()` primitive (./haptics) —
// native OS haptic inside a Tauri shell, web fallback otherwise. Kept as a thin
// alias so the open effect reads clearly.
function sheetHaptic(): void {
  fireHaptic("medium");
}

export interface DetentSheetMotion {
  readonly sheetRef: RefObject<HTMLDivElement | null>;
  readonly scrimRef: RefObject<HTMLDivElement | null>;
  /** This sheet's depth in the stack of open sheets. */
  readonly level: number;
  /** Slide out, then call `onClose`. */
  readonly dismiss: () => void;
  readonly onPointerDown: (event: ReactPointerEvent<HTMLDivElement>) => void;
  readonly onPointerMove: (event: ReactPointerEvent<HTMLDivElement>) => void;
  readonly onPointerUp: () => void;
  readonly onPointerCancel: () => void;
  readonly onTransitionEnd: (event: TransitionEvent<HTMLDivElement>) => void;
}

export function useDetentSheet(
  { open, onClose, anchor, peekDetent, isCover, frosted, surfaceColor, haptic }: {
    readonly open: boolean;
    readonly onClose: () => void;
    readonly anchor: "top" | "bottom";
    readonly peekDetent: boolean;
    readonly isCover: boolean;
    readonly frosted: boolean;
    readonly surfaceColor: string | undefined;
    readonly haptic: boolean;
  },
): DetentSheetMotion {
  // +1 hides downward (bottom sheet), −1 hides upward (top sheet). All geometry
  // is mirrored by this; `closedPx` (the slide distance) stays positive.
  const sign = anchor === "top" ? -1 : 1;
  // Lighter scrim under the frosted material so the page reads THROUGH the glass.
  let scrimMax = SCRIM_MAX;
  if (isCover) {
    scrimMax = COVER_SCRIM_MAX;
  } else if (frosted) {
    scrimMax = FROSTED_SCRIM_MAX;
  }

  const sheetRef = useRef<HTMLDivElement | null>(null);
  const scrimRef = useRef<HTMLDivElement | null>(null);
  const yRef = useRef(0); // current translateY (px), signed
  const geomRef = useRef<{ detents: number[]; closedPx: number }>({ detents: [0, 0], closedPx: 0 });
  // True once the open slide-in has played for the current open. A geometry
  // recompute WHILE already open (e.g. `cover` toggled by the keyboard
  // showing/hiding, switching full-screen ↔ content-height) must NOT re-seed the
  // closed offset + re-slide — that flickers the sheet off-screen and back on
  // every toggle. Reset when the sheet closes.
  const animatedRef = useRef(false);
  const dragRef = useRef<{ startPointerY: number; startY: number; samples: { t: number; y: number }[] } | null>(null);
  const rafRef = useRef(0);
  // Latest drag position waiting for the next animation frame. Keeping it in a
  // ref is important: several pointermoves commonly arrive before one frame,
  // and the sheet must paint the LAST one rather than lag at the first.
  const pendingYRef = useRef<number | null>(null);
  const movingTimerRef = useRef<ReturnType<typeof globalThis.setTimeout> | null>(null);
  // Mirror props into refs so `paint` (deps []) reads the latest without being
  // re-created (which would replay the open animation).
  const surfaceColorRef = useRef(surfaceColor);
  const signRef = useRef(sign);
  const scrimMaxRef = useRef(scrimMax);
  useEffect(() => {
    surfaceColorRef.current = surfaceColor;
    signRef.current = sign;
    scrimMaxRef.current = scrimMax;
  }, [surfaceColor, sign, scrimMax]);

  // Write translateY + scrim opacity straight to the DOM (no React render). The
  // settle rides a CSS transition; an active drag turns it off so the sheet
  // tracks the finger 1:1.
  const paint = useCallback((y: number, animate: boolean): void => {
    yRef.current = y;
    const { closedPx } = geomRef.current;
    const sheet = sheetRef.current;
    const scrim = scrimRef.current;
    if (sheet) {
      // A settled sheet promotes its nested overflow body so iOS can momentum-
      // scroll it asynchronously. While the SHEET ITSELF moves, however, that
      // creates a promoted tiled scroller inside another moving layer; on a
      // chart-heavy page physical iPhones then spend the transition relocating
      // the whole layer subtree and visibly drop compositor frames even though
      // the JS thread is idle. Mark the short moving phase so descendant
      // scrollers collapse back into the sheet's single cached layer. The
      // transform transition-end below restores their async promotion once the
      // surface is stationary again.
      sheet.dataset["detentMoving"] = "";
      if (movingTimerRef.current !== null) {
        globalThis.clearTimeout(movingTimerRef.current);
        movingTimerRef.current = null;
      }
      sheet.style.transition = animate ? `transform ${String(SETTLE_MS)}ms ${SETTLE_EASE}` : "none";
      sheet.style.transform = `translateY(${String(y)}px)`;
      if (animate) {
        // A zero-distance snap does not emit transitionend. Keep a timeout as
        // the deterministic fallback so merely tapping the grab bar cannot
        // leave nested momentum scrolling disabled for the rest of the sheet.
        movingTimerRef.current = globalThis.setTimeout(() => {
          delete sheet.dataset["detentMoving"];
          movingTimerRef.current = null;
        }, SETTLE_MS + 34);
      }
    }
    if (scrim) {
      scrim.style.transition = animate ? `opacity ${String(SETTLE_MS)}ms ${SETTLE_EASE}` : "none";
      scrim.style.opacity = String(scrimOpacityAt(y, closedPx, scrimMaxRef.current));
    }
    // Match the status bar to the scrim, but only at settle points: iOS paints
    // `theme-color` with a hard snap (no animation), so a per-frame write during
    // the drag would jank. `animate` is true exactly on the settle transitions
    // (open / snap / dismiss); the bar then steps between detents, not per frame.
    const surface = surfaceColorRef.current;
    if (animate && surface !== undefined) {
      setStatusBarColor(dimHex(surface, scrimOpacityAt(y, closedPx, scrimMaxRef.current)));
    }
  }, []);

  // Pending `onClose` after the dismiss slide-out. Tracked so a programmatic
  // close, reopen, or unmount cancels it — a stale timer used to close a sheet
  // that had been reopened in the meantime — and so repeated dismiss requests
  // (Escape twice, scrim tap during a flick) collapse into one.
  const dismissTimerRef = useRef<ReturnType<typeof globalThis.setTimeout> | null>(null);
  const onCloseRef = useRef(onClose);
  useEffect(() => {
    onCloseRef.current = onClose;
  }, [onClose]);
  const cancelPendingDismiss = useCallback((): void => {
    if (dismissTimerRef.current !== null) {
      globalThis.clearTimeout(dismissTimerRef.current);
      dismissTimerRef.current = null;
    }
  }, []);

  useEffect(() => () => {
    if (movingTimerRef.current !== null) {
      globalThis.clearTimeout(movingTimerRef.current);
    }
    cancelPendingDismiss();
  }, [cancelPendingDismiss]);

  // Measure the sheet against its CURRENT rendered content. The sheet sizes to
  // its content, which can change while open (async rows, an expanding section,
  // rotation), so this runs on open, on every size change, and again at drag and
  // dismiss start — never trust the height captured when the sheet opened.
  const measureGeometry = useCallback((): { detents: number[]; closedPx: number } => {
    const h = globalThis.innerHeight;
    // The sheet's ACTUAL rendered height — content-driven, clamped by the CSS
    // maxHeight (DETENT_SHEET_MAX_FRACTION vh). This is both the slide-out distance and the
    // "full" extent: opening at translateY 0 reveals the whole sheet, so a short
    // confirm shows its actions without any drag. offsetHeight (not a vh
    // computation) is exact under the iOS Safari 100vh-vs-innerHeight gap.
    const closedPx = sheetRef.current?.offsetHeight ?? DETENT_SHEET_MAX_FRACTION * h;
    // Two levels only when the content is tall enough for a peek to be a
    // distinct stop; otherwise a single content-sized level. Detents are
    // translateY values, ordered most-hidden → full (0).
    // A cover is a single full level (flick down dismisses) — never a peek, even
    // though it's tall enough to otherwise earn one.
    const hasPeek = peekDetent && !isCover && closedPx >= PEEK_ENABLE_FRACTION * h;
    const peekY = sign * (closedPx - PEEK_FRACTION * h);
    const detents = hasPeek ? [peekY, 0] : [0];
    geomRef.current = { detents, closedPx };
    return geomRef.current;
  }, [peekDetent, isCover, sign]);

  // Seed the closed transform before paint. A retained sheet still has its
  // previous open transform; a passive effect briefly paints that whole surface
  // before moving it offscreen, doubling first-frame rasterization on WebKit.
  useLayoutEffect(() => {
    if (!open) {
      animatedRef.current = false;
      cancelPendingDismiss();
      return;
    }
    const { detents, closedPx } = measureGeometry();
    const openY = detents.at(-1) ?? 0; // full
    if (animatedRef.current) {
      // Already open — this is a geometry change (cover ↔ content-height), the
      // CSS height/anchor already updated reactively. Just settle to the open
      // position (snaps a stale peek offset to full); never re-seed + re-slide.
      paint(openY, true);
      return;
    }
    animatedRef.current = true;
    if (haptic) {
      sheetHaptic(); // light tap on open (best-effort; see sheetHaptic)
    }
    paint(sign * closedPx, false); // seed closed (no transition)…
    const id = globalThis.requestAnimationFrame(() => paint(openY, true)); // …then slide open
    return () => globalThis.cancelAnimationFrame(id);
  }, [open, paint, sign, isCover, peekDetent, haptic, measureGeometry, cancelPendingDismiss]);

  // Keep the detents live while open. A sheet resting on a detent whose offset
  // changed (or vanished — content shrank below the peek threshold) settles to
  // the nearest current detent; a sheet in transit (opening, dragging,
  // dismissing) is left alone, since those paths re-measure themselves.
  useEffect(() => {
    const sheet = sheetRef.current;
    if (!open || !sheet || typeof ResizeObserver === "undefined") {
      return;
    }
    const observer = new ResizeObserver(() => {
      if (dragRef.current || dismissTimerRef.current !== null) {
        return;
      }
      const previous = geomRef.current;
      const y = yRef.current;
      const { detents } = measureGeometry();
      if (!previous.detents.includes(y) || detents.includes(y)) {
        return;
      }
      let best = detents[0] ?? 0;
      for (const d of detents) {
        if (Math.abs(d - y) < Math.abs(best - y)) {
          best = d;
        }
      }
      paint(best, true);
    });
    observer.observe(sheet);
    return () => observer.disconnect();
  }, [open, measureGeometry, paint]);

  const dismiss = useCallback((): void => {
    if (dismissTimerRef.current !== null) {
      return; // already sliding out
    }
    // Light tap on dismiss — the single choke point for every close path (flick
    // down, tap-outside, programmatic), mirroring the tap on open.
    fireHaptic("light");
    measureGeometry();
    paint(signRef.current * geomRef.current.closedPx, true);
    dismissTimerRef.current = globalThis.setTimeout(() => {
      dismissTimerRef.current = null;
      onCloseRef.current();
    }, SETTLE_MS);
  }, [paint, measureGeometry]);

  const onPointerDown = useCallback((e: ReactPointerEvent<HTMLDivElement>): void => {
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    measureGeometry();
    dragRef.current = { startPointerY: e.clientY, startY: yRef.current, samples: [{ t: e.timeStamp, y: e.clientY }] };
  }, [measureGeometry]);

  const onPointerMove = useCallback(
    (e: ReactPointerEvent<HTMLDivElement>): void => {
      const d = dragRef.current;
      if (!d) {
        return;
      }
      const s = signRef.current;
      const { closedPx } = geomRef.current;
      let y = d.startY + (e.clientY - d.startPointerY);
      if (s * y < 0) {
        y *= 0.12; // rubberband past full-open
      }
      // Don't drag past fully hidden (sign*closedPx).
      y = s > 0 ? Math.min(y, closedPx) : Math.max(y, -closedPx);
      d.samples.push({ t: e.timeStamp, y: e.clientY });
      if (d.samples.length > 5) {
        d.samples.shift();
      }
      pendingYRef.current = y;
      if (rafRef.current === 0) {
        rafRef.current = globalThis.requestAnimationFrame(() => {
          rafRef.current = 0;
          const pendingY = pendingYRef.current;
          pendingYRef.current = null;
          if (pendingY !== null) {
            paint(pendingY, false);
          }
        });
      }
    },
    [paint],
  );

  const flushPendingDragFrame = useCallback((): void => {
    if (rafRef.current !== 0) {
      globalThis.cancelAnimationFrame(rafRef.current);
      rafRef.current = 0;
    }
    // Flush the final coalesced move before projecting the release. Previously
    // pointerup cancelled it, so the sheet could jump back a frame and choose a
    // detent from a stale visual position.
    const pendingY = pendingYRef.current;
    pendingYRef.current = null;
    if (pendingY !== null) {
      paint(pendingY, false);
    }
  }, [paint]);

  const finishDrag = useCallback((projectVelocity: boolean): void => {
    const d = dragRef.current;
    dragRef.current = null;
    flushPendingDragFrame();
    if (!d) {
      return;
    }
    const s = signRef.current;
    const { detents, closedPx } = geomRef.current;
    const last = d.samples.at(-1);
    const prev = d.samples.at(-2) ?? last;
    if (!last || !prev) {
      return;
    }
    const dt = last.t - prev.t;
    const vy = dt > 0 ? (last.y - prev.y) / dt : 0; // px/ms, + = downward
    const projected = yRef.current + (projectVelocity ? vy * PROJECTION_MS : 0);
    const low = detents[0] ?? 0; // most-hidden detent
    // Work in "hiddenness" (s*y: 0 open → closedPx hidden) so the thresholds are
    // anchor-agnostic: a fast flick toward hidden, or a projected position past
    // the half-way point between the lowest detent and fully hidden, dismisses.
    const lowHid = s * low;
    if (
      projectVelocity &&
      (s * vy > FLICK_DISMISS || s * projected > lowHid + (closedPx - lowHid) * 0.5)
    ) {
      dismiss();
      return;
    }
    let best = 0;
    detents.forEach((dd, i) => {
      if (Math.abs(dd - projected) < Math.abs((detents[best] ?? 0) - projected)) {
        best = i;
      }
    });
    paint(detents[best] ?? 0, true);
  }, [dismiss, flushPendingDragFrame, paint]);

  const onPointerUp = useCallback((): void => finishDrag(true), [finishDrag]);
  // iOS can cancel a captured pointer when a system gesture or interruption
  // wins. Never strand the surface mid-drag: discard velocity and settle to the
  // nearest valid detent. lostpointercapture shares the same idempotent cleanup;
  // after a normal pointerup dragRef is already null, so it is a no-op.
  const onPointerCancel = useCallback((): void => finishDrag(false), [finishDrag]);

  // Track this sheet in the module open-count while open, so other fixed chrome
  // (a floating puck) can recede behind it — the inline sheet can't out-stack a
  // root-level fixed element via z-index alone (see detent-sheet-open.ts). The
  // returned `level` is this sheet's depth in the open stack; it drives the
  // scrim/surface z-index below so a later sheet's scrim covers an earlier sheet
  // (otherwise every sheet shares one z-band and the lower one peeks through).
  const [stackLevel, setStackLevel] = useState(0);
  const levelRef = useRef(-1);
  useEffect(() => {
    if (!open) {
      return;
    }
    const { level: l, close } = markDetentSheetOpen();
    levelRef.current = l;
    // The level is only knowable AFTER markDetentSheetOpen() imperatively
    // registers this sheet (mount/unmount side effects), so storing the
    // returned depth via setState here is the correct pattern — not the
    // render-loop anti-pattern the rule guards against.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setStackLevel(l);
    return () => {
      levelRef.current = -1;
      close();
    };
  }, [open]);

  // Escape closes — keyboard parity with a dialog, without being a Modal. Every
  // open sheet listens on the window, so only the topmost one responds: one
  // Escape peels one layer off a stack instead of closing all of them.
  useEffect(() => {
    if (!open) {
      return;
    }
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === "Escape" && isTopmostDetentSheet(levelRef.current)) {
        dismiss();
      }
    };
    globalThis.addEventListener("keydown", onKey);
    return () => globalThis.removeEventListener("keydown", onKey);
  }, [open, dismiss]);

  // Status-bar tint that `paint`'s settle-only write can't cover: (1) restore
  // the undimmed surface when the sheet closes/unmounts; (2) re-tint when
  // `surfaceColor` changes WHILE open (the settings sheet switches the theme).
  useEffect(() => {
    if (!open || surfaceColor === undefined) {
      return;
    }
    setStatusBarColor(dimHex(surfaceColor, scrimOpacityAt(yRef.current, geomRef.current.closedPx, scrimMax)));
    return () => {
      setStatusBarColor(surfaceColor);
    };
  }, [open, surfaceColor, scrimMax]);

  const onTransitionEnd = useCallback((event: TransitionEvent<HTMLDivElement>): void => {
    if (event.target === event.currentTarget && event.propertyName === "transform") {
      delete event.currentTarget.dataset["detentMoving"];
      if (movingTimerRef.current !== null) {
        globalThis.clearTimeout(movingTimerRef.current);
        movingTimerRef.current = null;
      }
    }
  }, []);

  return {
    sheetRef,
    scrimRef,
    level: stackLevel,
    dismiss,
    onPointerDown,
    onPointerMove,
    onPointerUp,
    onPointerCancel,
    onTransitionEnd,
  };
}
