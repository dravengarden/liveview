// SettingsSheet — the unified settings affordance.
//
// A gear button that opens the SAME settings surface everywhere, only the
// container adapts to the viewport:
//   • mobile (< sm): a bottom sheet that slides up from the bottom edge.
//   • desktop (≥ sm): a centered dialog.
//
// Apps fill it with their own settings rows via `children` (e.g. the shared
// ThemeModeControl). Keeping the gear + surface here means every app's settings
// look and behave identically.

import SettingsIcon from "@mui/icons-material/Settings";
import SettingsBrightnessIcon from "@mui/icons-material/SettingsBrightness";
import LightModeIcon from "@mui/icons-material/LightMode";
import DarkModeIcon from "@mui/icons-material/DarkMode";
import { Box, IconButton, ToggleButton, ToggleButtonGroup, Tooltip, Typography } from "@mui/material";
import { createContext, type ReactNode, useContext, useState } from "react";
import { createPortal } from "react-dom";

import { BottomSheet } from "./bottom-sheet.tsx";
import type { ThemeChoice } from "./theme-types.domain.ts";

const SettingsSurfaceOpen = createContext(true);
/** Retained settings panels suspend their UI-only work while hidden. */
export function useSettingsSurfaceOpen(): boolean {
  return useContext(SettingsSurfaceOpen);
}

export interface SettingsSheetProps {
  /** Heading at the top of the sheet/dialog. Default "Settings". */
  readonly title?: string;
  /** Settings rows — e.g. a {@link ThemeModeControl}. */
  readonly children: ReactNode;
  /** Widen the desktop/tablet dialog for content-rich settings (see
   *  {@link BottomSheet}'s `wide`). No effect on the mobile sheet. */
  readonly wide?: boolean;
  /** Give the MOBILE sheet a full-screen **frosted-glass cover**: a near-opaque
   *  material over an opaque backdrop, so the page never bleeds through. No
   *  effect on desktop — that is always a centered dialog. Opt-in. */
  readonly cover?: boolean;
  /** Mount the surface outside transformed/clipped navigation chrome. The gear
   *  stays inline; the caller owns a stable, untransformed overlay container. */
  readonly surfaceContainer?: HTMLElement | null;
}

/**
 * The gear + responsive settings surface. Drop it into a top-bar `actions` slot
 * (or any chrome); it owns its own open/close state.
 */
export function SettingsSheet(
  { title = "Settings", children, wide = false, cover = false, surfaceContainer }: SettingsSheetProps,
): ReactNode {
  const [open, setOpen] = useState(false);
  const close = (): void => {
    setOpen(false);
  };
  // BottomSheet wraps the body in its own px:2 gutter on every surface (the
  // mobile sheet AND the desktop dialog), so the body here is just the gap'd
  // column — no per-variant padding.
  const body = (
    <Box sx={{ display: "flex", flexDirection: "column", gap: 2 }}>
      {children}
    </Box>
  );
  const surface = (
    <BottomSheet open={open} onClose={close} title={title} wide={wide} cover={cover} keepMounted>
      <SettingsSurfaceOpen.Provider value={open}>{body}</SettingsSurfaceOpen.Provider>
    </BottomSheet>
  );

  return (
    <>
      <Tooltip title={title}>
        {
          /* Why the sm tier is bigger (48 vs 40/36): on a tablet (iPad) the gear
            sits near a rounded screen corner and is hard to hit at 40px. sm=600
            (MUI default) → tablet/iPad gets a 48px target; iPhone portrait (<600)
            stays 40; desktop (≥1200) stays the compact 36. */
        }
        <IconButton
          aria-label={title}
          onClick={() => setOpen(true)}
          size="small"
          sx={{ width: { xs: 40, sm: 48, lg: 36 }, height: { xs: 40, sm: 48, lg: 36 } }}
        >
          {
            /* `1.5rem` (the MUI default), to MATCH the ≡ nav toggle in NavShell —
              its `MenuIcon` carries no `fontSize`, so it renders at the rem-based
              default and grows when a host scales its root font. The gear used to
              be FIXED px ("chrome stays put"), but that left the two end controls
              visibly mismatched once the font was scaled up (the ≡ grew, the gear
              didn't). Keeping both on the same rem default makes them identical at
              every scale. 1.5rem == 24px at scale 1, so the iPad tap target stays
              well-filled and unscaled apps see no change. */
          }
          <SettingsIcon sx={{ fontSize: "1.5rem" }} />
        </IconButton>
      </Tooltip>
      {
        /* One responsive surface for every viewport (BottomSheet): a momentum
          sheet on mobile — full-screen frosted-glass cover when `cover` — and a
          centered dialog on desktop, with safe-area padding + status-bar dimming
          handled inside. `cover` only flavours the MOBILE sheet. */
      }
      {surfaceContainer ? createPortal(surface, surfaceContainer) : surface}
    </>
  );
}

const THEME_CHOICES: readonly { value: ThemeChoice; label: string; icon: ReactNode }[] = [
  { value: "system", label: "System", icon: <SettingsBrightnessIcon fontSize="small" /> },
  { value: "light", label: "Light", icon: <LightModeIcon fontSize="small" /> },
  { value: "dark", label: "Dark", icon: <DarkModeIcon fontSize="small" /> },
];

/**
 * Shared theme picker: a System / Light / Dark segmented control. Goes inside a
 * {@link SettingsSheet}. Identical in every app so theme selection feels the
 * same product-wide.
 */
export function ThemeModeControl(props: {
  readonly value: ThemeChoice;
  readonly onChange: (value: ThemeChoice) => void;
}): ReactNode {
  const { value, onChange } = props;
  return (
    <Box>
      <Typography variant="overline" sx={{ color: "text.secondary", display: "block", mb: 0.5 }}>
        Theme
      </Typography>
      <ToggleButtonGroup
        value={value}
        exclusive
        fullWidth
        size="small"
        onChange={(_e, next: ThemeChoice | null) => {
          // null = the active button was re-clicked; keep the current choice.
          if (next !== null) {
            onChange(next);
          }
        }}
      >
        {THEME_CHOICES.map((c) => (
          <ToggleButton key={c.value} value={c.value} sx={{ gap: 0.5, textTransform: "none" }}>
            {c.icon}
            {c.label}
          </ToggleButton>
        ))}
      </ToggleButtonGroup>
    </Box>
  );
}
