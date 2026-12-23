// The frame of NavShell (nav-shell.frame.tsx): the bar, the persistent sidebar, the
// spatial drawer with its backdrop and companion rail, and the content column.

import ChevronLeftIcon from "@mui/icons-material/ChevronLeft";
import MenuIcon from "@mui/icons-material/Menu";
import TocIcon from "@mui/icons-material/Toc";
import { alpha, Box, Button, IconButton, Tooltip, Typography } from "@mui/material";
import type { ReactNode, Ref } from "react";

const BOTTOM_PAD = "max(calc(env(safe-area-inset-bottom, 0px) - 22px), 6px)";
const SPATIAL_PHONE_WIDTH = "min(84%, 360px)";
const SPATIAL_TABLET_WIDTH = "min(64%, 560px)";

export interface NavShellBarViewProps {
  readonly barRef: Ref<HTMLElement>;
  /** A string gets single-line styling; a node is placed as is. */
  readonly title?: ReactNode;
  /** Bottom bar (inside the dock) instead of a top bar. */
  readonly bottom: boolean;
  readonly isMobile: boolean;
  /** The persistent sidebar is showing. */
  readonly sidebarShown: boolean;
  readonly toggleLabel: string;
  readonly onToggle: () => void;
  readonly backLabel?: string | undefined;
  readonly onBack?: (() => void) | undefined;
  readonly actions?: ReactNode;
  readonly navigationActions?: ReactNode;
}

/** The thin bar: navigation toggle, title and app actions. */
export function NavShellBarView({
  barRef,
  title,
  bottom,
  isMobile,
  sidebarShown,
  toggleLabel,
  onToggle,
  backLabel,
  onBack,
  actions,
  navigationActions,
}: NavShellBarViewProps): ReactNode {
  let toggleIcon: ReactNode = <MenuIcon />;
  if (sidebarShown) {
    toggleIcon = <ChevronLeftIcon />;
  } else if (isMobile) {
    toggleIcon = <TocIcon />;
  }

  // A string title gets the default single-line styling; a node title is
  // rendered raw in the slot, so an app can stack two lines (e.g. a chapter over
  // its book) or supply its own chrome.
  let titleSlot: ReactNode = <Box sx={{ flex: 1 }} />;
  if (typeof title === "string") {
    titleSlot = (
      <Typography
        variant="subtitle2"
        noWrap
        sx={{ fontWeight: 600, minWidth: 0, flex: 1 }}
      >
        {title}
      </Typography>
    );
  } else if (title != null) {
    titleSlot = (
      <Box
        sx={{
          minWidth: 0,
          flex: 1,
          display: "flex",
          flexDirection: "column",
          justifyContent: "center",
        }}
      >
        {title}
      </Box>
    );
  }

  return (
    <Box
      component="header"
      ref={barRef}
      data-lv-shell-bar="true"
      sx={{
        flexShrink: 0,
        display: "flex",
        alignItems: "center",
        gap: 0.5,
        // Keep the end buttons off the rounded display corners and a
        // landscape notch: the safe-area inset, floored to 12 px on phones and
        // 20 px on tablets, where the corner controls are hardest to hit.
        pl: {
          xs: "max(env(safe-area-inset-left, 0px), 12px)",
          sm: "max(env(safe-area-inset-left, 0px), 20px)",
        },
        pr: {
          xs: "max(env(safe-area-inset-right, 0px), 12px)",
          sm: "max(env(safe-area-inset-right, 0px), 20px)",
        },
        position: "relative",
        zIndex: (t) => t.zIndex.appBar,
        ...(bottom
          ? {
            // Pure padding model: no minimum height, so nothing is centred
            // into leftover space above the controls.
            pt: BOTTOM_PAD,
            pb: BOTTOM_PAD,
            bgcolor: "background.default",
            borderTop: 1,
            borderColor: "divider",
            // Under an accessory (the transport) the bar continues the same
            // row group: no seam and no top padding between the two.
            '[data-lv-dock-slot="accessory"]:not(:empty) ~ &': { pt: 0, borderTop: 0 },
          }
          : {
            // The top bar owns the notch and floats over content with an
            // elevation shadow.
            minHeight: 48,
            pt: "env(safe-area-inset-top, 0px)",
            bgcolor: "background.paper",
            boxShadow: 3,
          }),
      }}
    >
    <Tooltip title={toggleLabel}>
      {
        /* Primary mobile nav opener — 40px target on iPhone, compact 36 on
        desktop. On the tablet tier (sm=600+, i.e. iPad) raise it to 48 to
        MATCH the settings gear (see SettingsSheet): both end controls sit
        in the display's bottom rounded corners, where a 40px target is
        hard to hit. The gear got this bump; the symmetric left ≡ must too,
        or the bottom-left corner stays awkward to tap on iPad. */
      }
      <IconButton
        aria-label={toggleLabel}
        onClick={onToggle}
        size="small"
        sx={{
          width: { xs: 40, sm: 48, lg: 36 },
          height: { xs: 40, sm: 48, lg: 36 },
        }}
      >
        {toggleIcon}
      </IconButton>
    </Tooltip>
    {!isMobile && onBack && backLabel && (
      <Button
        onClick={onBack}
        endIcon={<Typography color="text.disabled">/</Typography>}
        sx={{
          minWidth: 0,
          px: 0.5,
          textTransform: "none",
          color: "text.secondary",
        }}
      >
        {backLabel}
      </Button>
    )}
    {titleSlot}
    <Box
      sx={{
        display: "flex",
        alignItems: "center",
        gap: 0.5,
        flexShrink: 0,
      }}
    >
      {actions}
      {!isMobile && navigationActions}
    </Box>
    </Box>
  );
}

export interface NavShellViewProps {
  readonly rootRef: Ref<HTMLDivElement>;
  readonly surfaceRef: Ref<HTMLDivElement>;
  readonly drawerRef: Ref<HTMLDivElement>;
  readonly maskRef: Ref<HTMLDivElement>;
  readonly backdropRef: Ref<HTMLDivElement>;
  /** Mobile navigation is a side drawer behind the translated surface. */
  readonly spatial: boolean;
  readonly mobileOpen: boolean;
  readonly sidebarShown: boolean;
  /** Desktop sidebar width in px. */
  readonly navWidth: number;
  readonly navigationLabel: string;
  readonly closeLabel: string;
  /** Navigation body of the persistent sidebar. */
  readonly navBody: ReactNode;
  /** Navigation body framed for the spatial drawer. */
  readonly temporaryNavBody: ReactNode;
  /** The sheet or drawer presentation of mobile navigation. */
  readonly mobileNavigation: ReactNode;
  /** The bar when it sits on top; a bottom bar lives in the dock instead. */
  readonly topBar?: ReactNode;
  readonly spatialAccessory?: ReactNode;
  readonly onClose: () => void;
  /** The content column: the app's content in its bottom dock. */
  readonly children: ReactNode;
}

export function NavShellView({
  rootRef,
  surfaceRef,
  drawerRef,
  maskRef,
  backdropRef,
  spatial,
  mobileOpen,
  sidebarShown,
  navWidth,
  navigationLabel,
  closeLabel,
  navBody,
  temporaryNavBody,
  mobileNavigation,
  topBar,
  spatialAccessory,
  onClose,
  children,
}: NavShellViewProps): ReactNode {
  return (
    <Box
      ref={rootRef}
      sx={{
        position: "relative",
        height: "100dvh",
        overflow: "hidden",
        bgcolor: "background.default",
      }}
    >
      {spatial && (
        <Box
          ref={drawerRef}
          role="navigation"
          aria-label={navigationLabel}
          aria-hidden={!mobileOpen}
          // A closed rail sits behind the reader but stays in the DOM: `inert`
          // keeps its links out of the Tab order and hit testing, not just out
          // of the accessibility tree.
          inert={!mobileOpen}
          data-spatial-drawer
          sx={{
            position: "absolute",
            zIndex: 0,
            inset: 0,
            width: { xs: SPATIAL_PHONE_WIDTH, sm: SPATIAL_TABLET_WIDTH },
            maxWidth: "calc(100% - 48px)",
            height: "100%",
            pt: "env(safe-area-inset-top, 0px)",
            pb: "env(safe-area-inset-bottom, 0px)",
            pl: "env(safe-area-inset-left, 0px)",
            overflow: "hidden",
            // Match the navigation body through the bottom safe-area padding.
            // Using background.default here exposed a black strip below the
            // paper-colored rail on iPhones with a home indicator.
            bgcolor: "background.paper",
            backfaceVisibility: "hidden",
          }}
        >
          {temporaryNavBody}
        </Box>
      )}
      {spatial && (
        <Box
          ref={maskRef}
          aria-hidden
          sx={{
            position: "absolute",
            zIndex: 0,
            inset: 0,
            bgcolor: "background.default",
            pointerEvents: "none",
            backfaceVisibility: "hidden",
          }}
        />
      )}
      <Box
        ref={surfaceRef}
        data-spatial-drawer-surface={spatial ? "true" : undefined}
        sx={{
          position: "relative",
          zIndex: spatial ? 1 : undefined,
          display: "flex",
          flexDirection: "column",
          width: "100%",
          height: "100%",
          overflow: "hidden",
          bgcolor: "background.default",
          transformOrigin: "left center",
          backfaceVisibility: spatial ? "hidden" : undefined,
          contain: spatial ? "paint" : undefined,
        }}
      >
        {topBar}

        <Box
          sx={{
            display: "flex",
            flex: 1,
            minHeight: 0,
            overflow: "hidden",
          }}
        >
          {sidebarShown && (
            <Box
              sx={{
                flexShrink: 0,
                width: navWidth,
                height: "100%",
                borderRight: 1,
                borderColor: "divider",
                bgcolor: "background.paper",
                overflow: "hidden",
                display: "flex",
                flexDirection: "column",
              }}
            >
              {navBody}
            </Box>
          )}

          {
            /* Mobile nav body. A bottom bar presents it as the momentum
            DetentSheet (drag handle, rounded top, swipe-to-dismiss) — the same
            sheet every other bottom-anchored surface uses, so it feels native
            and consistent. A top bar keeps the plain top Drawer that slides
            down from under it. */
          }
          {mobileNavigation}

          <Box
            sx={{
              flex: 1,
              minWidth: 0,
              display: "flex",
              flexDirection: "column",
              overflow: "hidden",
              // The dock's positioning context and `--lv-dock-h` host.
              position: "relative",
            }}
          >
            {children}
          </Box>
        </Box>
        {spatial && (
          <Box
            ref={backdropRef}
            role="button"
            data-lv-spatial-backdrop
            tabIndex={mobileOpen ? 0 : -1}
            aria-label={closeLabel}
            aria-hidden={!mobileOpen}
            onClick={onClose}
            onKeyDown={(event) => {
              if (event.key === "Enter" || event.key === " ") {
                onClose();
              }
            }}
            sx={{
              position: "absolute",
              inset: 0,
              zIndex: (t) => t.zIndex.modal - 1,
              pointerEvents: "none",
              cursor: "default",
              '&[aria-hidden="false"]': { pointerEvents: "auto", cursor: "pointer" },
              // Matrix keeps the trailing workspace legible as spatial context,
              // but subdued enough that the revealed rail is unquestionably the
              // active plane. Keep the tint stable and let the spatial compositor
              // drive its opacity with the drawer offset. Tying the colour to the
              // delayed React open-state commit left a second 180ms full-screen
              // fade after the close translation had already finished — visible
              // on WKWebView as a backdrop flash.
              bgcolor: (t) =>
                alpha(
                  t.palette.common.black,
                  t.palette.mode === "dark" ? 0.10 : 0.035,
                ),
              opacity: 0,
            }}
          />
        )}
      </Box>
      {spatial && spatialAccessory && (
        <Box
          aria-hidden={!mobileOpen}
          data-spatial-drawer-ignore
          data-lv-spatial-accessory
          sx={{
            position: "absolute",
            // This rail is a sibling of the translated reader, so it remains
            // inside the actually-visible trailing 16% instead of being clipped
            // with the reader's full-width transport. It sits above the reader's
            // tap-to-close backdrop only for this bounded control. Keep it hidden
            // during direct manipulation so the full transport moves continuously
            // with the reader; reveal it only after React commits `mobileOpen`.
            // App chrome must remain below root-level settings and other sheets.
            zIndex: (t) => t.zIndex.appBar,
            left: { xs: SPATIAL_PHONE_WIDTH, sm: SPATIAL_TABLET_WIDTH },
            right: 0,
            bottom: "calc(var(--shell-bar-h, 0px) + 12px)",
            // Keep this bounded control laid out before the first reveal. A
            // display:none -> flex flip otherwise performs its cold layout in
            // the same frame that starts translating the full reader.
            display: "flex",
            visibility: "hidden",
            '&[aria-hidden="false"]': { visibility: "visible", pointerEvents: "auto" },
            justifyContent: "center",
            alignItems: "center",
            pointerEvents: "none",
          }}
        >
          {spatialAccessory}
        </Box>
      )}
    </Box>
  );
}
