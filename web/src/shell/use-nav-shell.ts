// NavShell's behaviour: the responsive tier, the persisted desktop collapse, the
// temporary navigation's open state and the spatial drawer's gesture binding.

import { useMediaQuery, useTheme } from "@mui/material";
import {
  type RefObject,
  useCallback,
  useEffect,
  useRef,
  useState,
} from "react";

import { EDGE_BACK_WIDTH } from "./edge-back-gesture.ts";
import { prepareSelectionHaptic, selectionHaptic } from "./haptics.ts";
import {
  bindSpatialDrawer,
  type SpatialDrawerSettle,
} from "./spatial-drawer.ts";

// Width below which nav collapses to a hamburger + top drawer. `lg` (1200px),
// not MUI's `sm`: tablets — iPad portrait (768–834) and landscape (1024–1180) —
// and an embedding iframe (which eats horizontal room) should all get the
// drawer rather than a cramped desktop sidebar.
export type Breakpoint = "sm" | "md" | "lg" | "xl" | number;

function loadCollapsed(appKey: string): boolean {
  return globalThis.localStorage.getItem(`${appKey}-nav-collapsed`) === "true";
}

function saveCollapsed(appKey: string, collapsed: boolean): void {
  globalThis.localStorage.setItem(`${appKey}-nav-collapsed`, String(collapsed));
}

export interface NavShellState {
  readonly barRef: RefObject<HTMLElement | null>;
  readonly rootRef: RefObject<HTMLDivElement | null>;
  readonly surfaceRef: RefObject<HTMLDivElement | null>;
  readonly drawerRef: RefObject<HTMLDivElement | null>;
  readonly maskRef: RefObject<HTMLDivElement | null>;
  readonly backdropRef: RefObject<HTMLDivElement | null>;
  readonly isMobile: boolean;
  readonly spatial: boolean;
  readonly mobileOpen: boolean;
  readonly collapsed: boolean;
  readonly sidebarShown: boolean;
  readonly closeMobile: () => void;
  readonly onToggle: () => void;
}

export function useNavShell(
  { appKey, breakpoint, mobilePresentation, bottom, onBack }: {
    readonly appKey: string;
    readonly breakpoint: Breakpoint;
    readonly mobilePresentation: "sheet" | "sidebar";
    readonly bottom: boolean;
    readonly onBack: (() => void) | undefined;
  },
): NavShellState {
  const theme = useTheme();
  const isMobile = useMediaQuery(
    typeof breakpoint === "number"
      ? `(max-width:${breakpoint - 0.05}px)`
      : theme.breakpoints.down(breakpoint),
  );
  const isPhone = useMediaQuery(theme.breakpoints.down("sm"));
  const spatial = isMobile && mobilePresentation === "sidebar";

  // The bottom bar's height, published on the shell root for the spatial
  // drawer's stationary companion, which sits just above the bar (the rest of
  // the dock travels with the translated reader).
  const barRef = useRef<HTMLElement | null>(null);
  const spatialRootRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    const barEl = barRef.current;
    const rootEl = spatialRootRef.current;
    if (!bottom || !barEl || !rootEl) {
      return;
    }
    const publish = (): void => {
      rootEl.style.setProperty("--shell-bar-h", `${barEl.offsetHeight}px`);
    };
    publish();
    const ro = new ResizeObserver(publish);
    ro.observe(barEl);
    return () => {
      ro.disconnect();
      rootEl.style.removeProperty("--shell-bar-h");
    };
  }, [bottom]);

  const [mobileOpen, setMobileOpen] = useState(false);
  const [collapsed, setCollapsed] = useState(() => loadCollapsed(appKey));
  const mobileOpenRef = useRef(mobileOpen);
  mobileOpenRef.current = mobileOpen;
  const spatialSurfaceRef = useRef<HTMLDivElement | null>(null);
  const spatialDrawerRef = useRef<HTMLDivElement | null>(null);
  const spatialMaskRef = useRef<HTMLDivElement | null>(null);
  const spatialBackdropRef = useRef<HTMLDivElement | null>(null);
  const spatialSettleRef = useRef<SpatialDrawerSettle | null>(null);

  // The native iOS status-bar safe area exposes the document root rather than
  // the drawer element. While the spatial rail is open, hand that canvas the
  // same resolved surface token as the rail; otherwise warm themes show a
  // bgDefault band above a bgPaper drawer. Also publish an explicit open-state
  // attribute so the app-level fixed status material can be REMOVED while the
  // drawer itself owns this edge. Physical WKWebView can retain the old raster
  // for a fixed layer whose background only changes through a custom property;
  // removing that compositor layer is the reliable repaint boundary.
  useEffect(() => {
    const root = document.documentElement;
    if (spatial && mobileOpen) {
      root.setAttribute("data-lv-spatial-drawer-open", "");
    } else {
      root.removeAttribute("data-lv-spatial-drawer-open");
    }
    return () => {
      root.removeAttribute("data-lv-spatial-drawer-open");
    };
  }, [mobileOpen, spatial]);

  const closeMobile = useCallback(() => {
    if (spatialSettleRef.current) {
      spatialSettleRef.current(false);
      return;
    }
    setMobileOpen(false);
  }, []);

  useEffect(() => {
    if (!spatial) {
      return;
    }
    const root = spatialRootRef.current;
    const surface = spatialSurfaceRef.current;
    const drawer = spatialDrawerRef.current;
    const mask = spatialMaskRef.current;
    const backdrop = spatialBackdropRef.current;
    if (!root || !surface || !drawer || !mask || !backdrop) {
      return;
    }
    const binding = bindSpatialDrawer({
      gestureTarget: root,
      surface,
      drawer,
      drawerMask: mask,
      backdrop,
      phone: isPhone,
      // The app-level iOS-style edge swipe uses the first 28px to return to
      // the bookshelf. Let that gesture win there; the rest of the reading
      // surface still opens Contents, and an open drawer keeps the full width
      // available for swipe-to-close.
      reservedLeadingEdge: onBack ? EDGE_BACK_WIDTH : 0,
      getOpen: () => mobileOpenRef.current,
      setOpen: setMobileOpen,
      onPrepareThreshold: prepareSelectionHaptic,
      onThreshold: selectionHaptic,
    });
    spatialSettleRef.current = binding.settle;
    return () => {
      spatialSettleRef.current = null;
      binding.dispose();
    };
  }, [isPhone, onBack, spatial]);

  useEffect(() => {
    if (!spatial || !mobileOpen) {
      return;
    }
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === "Escape") {
        closeMobile();
      }
    };
    globalThis.addEventListener("keydown", onKeyDown);
    return () => globalThis.removeEventListener("keydown", onKeyDown);
  }, [closeMobile, mobileOpen, spatial]);

  // Leaving mobile (rotate / resize to desktop) drops the temporary drawer so
  // it can't linger as a stuck overlay or auto-reopen on return. React's
  // adjust-state-during-render-on-change pattern — NOT an effect: a synchronous
  // setState inside an effect triggers a cascading render (the React Compiler
  // flags it), and this is the documented alternative.
  const [wasMobile, setWasMobile] = useState(isMobile);
  if (wasMobile !== isMobile) {
    setWasMobile(isMobile);
    if (!isMobile && mobileOpen) {
      setMobileOpen(false);
    }
  }

  // The toggle: on mobile it opens the top drawer; on desktop it collapses /
  // expands the persistent sidebar (persisting the choice).
  const sidebarShown = !isMobile && !collapsed;
  const onToggle = useCallback(() => {
    if (isMobile) {
      if (spatialSettleRef.current) {
        spatialSettleRef.current(!mobileOpenRef.current);
        return;
      }
      setMobileOpen((v) => !v);
      return;
    }
    setCollapsed((v) => {
      const next = !v;
      saveCollapsed(appKey, next);
      return next;
    });
  }, [appKey, isMobile]);

  return {
    barRef,
    rootRef: spatialRootRef,
    surfaceRef: spatialSurfaceRef,
    drawerRef: spatialDrawerRef,
    maskRef: spatialMaskRef,
    backdropRef: spatialBackdropRef,
    isMobile,
    spatial,
    mobileOpen,
    collapsed,
    sidebarShown,
    closeMobile,
    onToggle,
  };
}
