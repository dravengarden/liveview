// BottomSheet — the unified modal-sheet primitive.
//
// One affordance, two surfaces by viewport:
//   • mobile (< sm): the shared DetentSheet — a momentum two-detent sheet that
//     slides up from the bottom (drag the bar to expand, flick down to dismiss).
//   • desktop (≥ sm): a centered MUI Dialog — a sheet + drag handle read wrong
//     on a wide, pointer-driven screen.
//
// The mobile feel lives entirely in DetentSheet (dep-free, non-Modal so it never
// perturbs a hosted iframe). BottomSheet just maps its title/children/actions
// onto DetentSheet's header/body/footer, so every app's modal sheet shares the
// exact same behaviour. Every app's modal sheet should use THIS, not a bespoke
// Drawer.
//
// No layer suffix: it contains DetentSheet, which has none, and reads the shell
// labels from a React context.

import { useMediaQuery, useTheme } from "@mui/material";
import type { ReactNode } from "react";

import {
  MobileSheetDismissView,
  SheetBodyView,
  SheetDialogView,
  SheetFooterView,
  SheetHeaderView,
} from "./bottom-sheet.view.tsx";
import { DetentSheet } from "./detent-sheet.tsx";
import { useShellLabels } from "./use-shell-labels.ts";

export {
  FloatingActionIsland,
  type MobileSheetAction,
  MobileSheetActionGroup,
} from "./bottom-sheet.view.tsx";

export interface BottomSheetProps {
  readonly open: boolean;
  readonly onClose: () => void;
  /** Heading shown at the top of the sheet/dialog. */
  readonly title?: ReactNode;
  /** Body content (scrolls when it overflows the sheet). */
  readonly children: ReactNode;
  /** Optional action row pinned to the bottom (e.g. Save / Cancel). */
  readonly actions?: ReactNode;
  /**
   * Desktop/tablet dialog width. Default is a compact ~444px dialog (right for
   * a handful of rows). Pass `wide` for content-rich surfaces (a palette grid +
   * font list + reading controls) so the dialog scales with the viewport
   * instead of staying cramped: ~560px on tablets, ~720px on wide desktops,
   * still shrinking to fit a narrow tablet. No effect on the mobile sheet.
   */
  readonly wide?: boolean;
  /** Retain expensive controls between openings. */
  readonly keepMounted?: boolean;
  /**
   * Force the bottom-sheet surface regardless of viewport width. Default is
   * width-driven (sheet `< sm`, centered dialog otherwise). Set this when the
   * host puts its chrome at the bottom on a wider tier too (e.g. a mobile-
   * browser-style bottom navbar on a tablet), so its modals keep rising from
   * the bottom instead of switching to a centered dialog.
   */
  readonly forceSheet?: boolean;
  /** Frosted-glass surface on the mobile sheet — forwarded to DetentSheet's
   *  `frosted` variant (translucent 磨砂玻璃 material + lighter scrim). No effect on
   *  the desktop dialog. Default false = solid. */
  readonly frosted?: boolean;
  /** Near-full-screen cover on the mobile sheet — forwarded to DetentSheet's
   *  `cover` variant (微信读书 / iOS pageSheet feel, frosted). No effect on the
   *  desktop dialog. Default false. */
  readonly cover?: boolean;
  /**
   * Mobile dismiss placement. The shared liquid-glass footer island is the
   * default; `header` is an explicit conventional close button, while `none`
   * lets a confirmation or custom action footer own dismissal. Desktop dialogs
   * are intentionally unchanged.
   */
  readonly mobileDismiss?: "header" | "footer" | "none";
  /** Render the mobile footer as a detached glass overlay over the scroll body.
   *  The body still reserves scroll clearance behind it. */
  readonly floatingActions?: boolean;
}

export function MobileSheetDismiss(
  { onClose, label }: { readonly onClose: () => void; readonly label?: string },
): ReactNode {
  const labels = useShellLabels();
  return <MobileSheetDismissView onClose={onClose} label={label ?? labels.close} />;
}

export function BottomSheet(
  {
    open,
    onClose,
    title,
    children,
    actions,
    wide = false,
    keepMounted = false,
    forceSheet = false,
    frosted = false,
    cover = false,
    mobileDismiss = "footer",
    floatingActions = true,
  }: BottomSheetProps,
): ReactNode {
  const theme = useTheme();
  const labels = useShellLabels();
  // useMediaQuery must run unconditionally (rules of hooks); OR with forceSheet
  // after.
  const widthIsMobile = useMediaQuery(theme.breakpoints.down("sm"));
  const isMobile = forceSheet || widthIsMobile;

  if (!isMobile) {
    return (
      <SheetDialogView
        open={open}
        onClose={onClose}
        title={title}
        actions={actions}
        wide={wide}
        keepMounted={keepMounted}
      >
        {children}
      </SheetDialogView>
    );
  }

  // Mobile: the shared momentum sheet. The title row rides the drag bar.
  return (
    <DetentSheet
      open={open}
      keepMounted={keepMounted}
      onClose={onClose}
      frosted={frosted}
      cover={cover}
      footerOverlay={floatingActions}
      ariaLabel={typeof title === "string" ? title : undefined}
      // Dim the standalone status bar in lockstep with the scrim, and — since
      // surfaceColor is also what DetentSheet RESTORES the bar to on close —
      // make that resting colour the page's, not the sheet's. The status-bar
      // strip sits in the scrim gap ABOVE the sheet, over the dimmed page
      // (`background.default`, the app's body + AppBar surface), not over the
      // sheet's `paper`. Using `default` both dims the strip against the right
      // base AND leaves the bar matching the navbar after close — paper left it
      // a shade off the navbar every time the theme changed (theme is only
      // switchable from inside a sheet). Reactive, so a theme switch while the
      // sheet is open restores the new theme's colour. Inert when hosted.
      surfaceColor={theme.palette.background.default}
      header={
        <SheetHeaderView
          title={title}
          closeLabel={mobileDismiss === "header" ? labels.close : undefined}
          onClose={onClose}
        />
      }
      footer={actions == null && mobileDismiss !== "footer"
        ? undefined
        : (
          <SheetFooterView
            actions={actions}
            dismissLabel={mobileDismiss === "footer" ? labels.close : undefined}
            onClose={onClose}
          />
        )}
    >
      <SheetBodyView>{children}</SheetBodyView>
    </DetentSheet>
  );
}
