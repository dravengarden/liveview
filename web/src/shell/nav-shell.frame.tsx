// NavShell — the unified app-navigation primitive.
//
// One nav behavior for every app, and NO floating affordances (they read as
// gimmicky and, over a reading column, hurt usability). The shape:
//
//   • A thin bar (a solid flex sibling by default) holds the menu toggle,
//     the title, and app actions. It sits at the top by default; `barPosition`
//     can drop it to the bottom for a mobile-browser-style bar.
//   • Desktop (≥ breakpoint): a persistent left sidebar with the app's nav
//     body. The toggle collapses it to just the content; collapsed, the toggle
//     becomes a hamburger that brings it back.
//   • Mobile (< breakpoint): the toggle opens the same nav body in a sheet that
//     follows the bar edge, or an opt-in full-height left sidebar.
//
// The shell owns the frame + responsive state; each app supplies its nav body via
// `nav` and its content via `children`, so apps stay distinct while the chrome is
// identical. Whether the desktop sidebar is collapsed is a preference the app
// keeps: it comes in as `collapsed`.
//
// A bottom bar is the last row of the content column's BottomDock, so it
// shares one opaque material with any strip or accessory the app portals into
// the dock, and content scrolls under it (padded by `--lv-dock-h`). A top bar
// is a solid flex sibling above the content.
//
// The behaviour lives in use-nav-shell.ts, the markup in nav-shell.view.tsx.

import { type ReactNode, useMemo } from "react";

import { BottomDock } from "./bottom-dock.frame.tsx";
import { DetentSheet } from "./detent-sheet.frame.tsx";
import { MobileNavigationDrawerView } from "./mobile-navigation.view.tsx";
import { NavShellBarView, NavShellView } from "./nav-shell.view.tsx";
import { TemporaryNavView } from "./temporary-nav.view.tsx";
import { type Breakpoint, useNavShell } from "./use-nav-shell.ts";
import { useShellLabels } from "./use-shell-labels.ts";

/** Handed to the `nav` render-prop so the body can drive the shell. */
export interface NavShellApi {
  /** Close temporary mobile navigation after the user picks a nav item. */
  readonly closeMobile: () => void;
  /** True while the viewport uses temporary mobile navigation. */
  readonly isMobile: boolean;
  readonly visible: boolean;
}

export interface NavShellProps {
  /** The persistent desktop sidebar is collapsed to just the content. */
  readonly collapsed: boolean;
  /** The reader collapsed or expanded the desktop sidebar. */
  readonly onCollapsedChange: (collapsed: boolean) => void;
  /** Shown in the top bar (e.g. the app or current doc name). */
  readonly title?: ReactNode;
  /** Desktop expanded sidebar width in px. Default 280. */
  readonly navWidth?: number;
  /** Viewport width below which nav becomes temporary. Default "lg". */
  readonly breakpoint?: Breakpoint;
  /** Mobile navigation presentation. `sheet` follows the bar edge; `sidebar`
   *  uses a full-height left navigation pane sized like Matrix's touch rail. */
  readonly mobilePresentation?: "sheet" | "sidebar";
  /** The navigation body. Render-prop receives {@link NavShellApi}. */
  readonly nav: (api: NavShellApi) => ReactNode;
  readonly navTitle?: string;
  readonly backLabel?: string;
  readonly onBack?: () => void;
  /** App-specific top-bar actions (e.g. settings), placed at the bar's end. */
  readonly actions?: ReactNode;
  /** Actions that live inside temporary navigation on touch layouts and return
   *  to the app bar beside `actions` on desktop (for example Settings). */
  readonly navigationActions?: ReactNode;
  /** Compact app-owned control shown in the trailing rail while a spatial
   *  mobile drawer is open. The shell owns its placement; the app owns its
   *  semantics (for LiveView this is the stable playback entry point). */
  readonly spatialAccessory?: ReactNode;
  /** Where the bar sits. Default "top". "bottom" makes it a mobile-browser-style
   *  bottom bar (the content fills above it, the nav drawer slides UP from it),
   *  and the bar owns the home-indicator inset instead of the notch. Apps gate
   *  this on their own mobile tier — desktop is best left "top". */
  readonly barPosition?: "top" | "bottom";
  /** The main content area. */
  readonly children: ReactNode;
}

export function NavShell(props: NavShellProps): ReactNode {
  const {
    collapsed,
    onCollapsedChange,
    title,
    navWidth = 280,
    breakpoint = "lg",
    mobilePresentation = "sheet",
    nav,
    navTitle,
    backLabel,
    onBack,
    actions,
    navigationActions,
    spatialAccessory,
    barPosition = "top",
    children,
  } = props;
  const bottom = barPosition === "bottom";
  const labels = useShellLabels();
  const {
    barRef,
    isMobile,
    spatial,
    mobileOpen,
    sidebarShown,
    closeMobile,
    onToggle,
    ...frame
  } = useNavShell({ collapsed, onCollapsedChange, breakpoint, mobilePresentation, bottom, onBack });

  // The body receives visibility so its background work can pause with the pane.
  // Sidebar memoizes the individual chapter rows across visibility changes.
  const navBody = useMemo(
    () => nav({ closeMobile, isMobile, visible: isMobile ? mobileOpen : !collapsed }),
    [nav, closeMobile, isMobile, mobileOpen, collapsed],
  );
  const temporaryNavBody = (
    <TemporaryNavView
      title={navTitle}
      backLabel={backLabel}
      onBack={onBack}
      onClose={closeMobile}
      spatial={spatial}
      actions={navigationActions}
      labels={labels}
    >
      {navBody}
    </TemporaryNavView>
  );
  // The `sidebar` presentation is the spatial drawer inside NavShellView. A
  // `sheet` follows the bar: the momentum sheet over a bottom bar, a plain
  // drawer that slides down from under a top bar.
  const mobileNavigationOpen = isMobile && mobileOpen;
  let mobileNavigation: ReactNode = null;
  if (mobilePresentation === "sheet") {
    mobileNavigation = bottom
      ? (
        <DetentSheet
          open={mobileNavigationOpen}
          onClose={closeMobile}
          ariaLabel={labels.navigation}
          peekDetent={false}
        >
          {temporaryNavBody}
        </DetentSheet>
      )
      : (
        <MobileNavigationDrawerView open={mobileNavigationOpen} onClose={closeMobile}>
          {temporaryNavBody}
        </MobileNavigationDrawerView>
      );
  }
  let toggleLabel = labels.openNavigation;
  if (sidebarShown) {
    toggleLabel = labels.collapseNavigation;
  } else if (isMobile && mobileOpen) {
    toggleLabel = labels.closeNavigation;
  }

  const bar = (
    <NavShellBarView
      barRef={barRef}
      title={title}
      bottom={bottom}
      isMobile={isMobile}
      sidebarShown={sidebarShown}
      toggleLabel={toggleLabel}
      onToggle={onToggle}
      backLabel={backLabel}
      onBack={onBack}
      actions={actions}
      navigationActions={navigationActions}
    />
  );

  return (
    <NavShellView
      {...frame}
      spatial={spatial}
      mobileOpen={mobileOpen}
      sidebarShown={sidebarShown}
      navWidth={navWidth}
      navigationLabel={navTitle ?? labels.navigation}
      closeLabel={labels.closeNavigation}
      navBody={navBody}
      temporaryNavBody={temporaryNavBody}
      mobileNavigation={mobileNavigation}
      topBar={bottom ? undefined : bar}
      spatialAccessory={spatialAccessory}
      onClose={closeMobile}
    >
      <BottomDock bar={bottom ? bar : undefined}>{children}</BottomDock>
    </NavShellView>
  );
}
