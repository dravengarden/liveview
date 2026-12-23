import SettingsIcon from "@mui/icons-material/Settings";
import SettingsBrightnessIcon from "@mui/icons-material/SettingsBrightness";
import LightModeIcon from "@mui/icons-material/LightMode";
import DarkModeIcon from "@mui/icons-material/DarkMode";
import { Box, IconButton, ToggleButton, ToggleButtonGroup, Tooltip, Typography } from "@mui/material";
import type { ReactNode } from "react";

import type { ThemeChoice } from "./theme-types.domain.ts";

/** The gear that opens the settings surface. */
export function SettingsGearView(
  { title, onOpen }: { readonly title: string; readonly onOpen: () => void },
): ReactNode {
  return (
    <Tooltip title={title}>
      {
        /* Why the sm tier is bigger (48 vs 40/36): on a tablet (iPad) the gear
          sits near a rounded screen corner and is hard to hit at 40px. sm=600
          (MUI default) → tablet/iPad gets a 48px target; iPhone portrait (<600)
          stays 40; desktop (≥1200) stays the compact 36. */
      }
      <IconButton
        aria-label={title}
        onClick={onOpen}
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
  );
}

/** The column of settings rows. BottomSheet wraps the body in its own px:2 gutter
 *  on every surface (the mobile sheet AND the desktop dialog), so this is just
 *  the gap'd column — no per-variant padding. */
export function SettingsBodyView({ children }: { readonly children: ReactNode }): ReactNode {
  return (
    <Box sx={{ display: "flex", flexDirection: "column", gap: 2 }}>
      {children}
    </Box>
  );
}

const THEME_CHOICES: readonly { value: ThemeChoice; icon: ReactNode }[] = [
  { value: "system", icon: <SettingsBrightnessIcon fontSize="small" /> },
  { value: "light", icon: <LightModeIcon fontSize="small" /> },
  { value: "dark", icon: <DarkModeIcon fontSize="small" /> },
];

/** The System / Light / Dark segmented control. */
export function ThemeModeControlView(props: {
  readonly heading: string;
  readonly labels: Readonly<Record<ThemeChoice, string>>;
  readonly value: ThemeChoice;
  readonly onChange: (value: ThemeChoice) => void;
}): ReactNode {
  const { heading, labels, value, onChange } = props;
  return (
    <Box>
      <Typography variant="overline" sx={{ color: "text.secondary", display: "block", mb: 0.5 }}>
        {heading}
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
            {labels[c.value]}
          </ToggleButton>
        ))}
      </ToggleButtonGroup>
    </Box>
  );
}

const THEME_LABELS: Readonly<Record<ThemeChoice, string>> = {
  system: "System",
  light: "Light",
  dark: "Dark",
};

/**
 * Shared theme picker: a System / Light / Dark segmented control. Goes inside a
 * {@link SettingsSheet}. Identical in every app so theme selection feels the
 * same product-wide.
 */
export function ThemeModeControl(props: {
  readonly value: ThemeChoice;
  readonly onChange: (value: ThemeChoice) => void;
}): ReactNode {
  return <ThemeModeControlView heading="Theme" labels={THEME_LABELS} {...props} />;
}
