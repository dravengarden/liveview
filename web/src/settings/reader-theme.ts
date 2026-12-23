// The reader's palettes and the MUI theme built from each of them.

import {
  alpha,
  createTheme,
  type Theme as MuiTheme,
} from "@mui/material/styles";
import { LIVEVIEW_BRAND, LIVEVIEW_RADII } from "@/brand";
import type { Theme } from "@/types/settings.domain";
import { isDarkTheme } from "@/types/settings.domain";

// A device whose primary input can't hover (phone/tablet). Read ONCE at module
// load — a device's pointer capability doesn't change at runtime, and we don't
// want this to churn the memoized theme. See TOUCH_NO_HOVER usage below.
const TOUCH_NO_HOVER = typeof window !== "undefined" &&
  typeof window.matchMedia === "function" &&
  window.matchMedia("(hover: none)").matches;

export interface ThemeColors {
  primary: string;
  bgDefault: string;
  bgPaper: string;
  textPrimary: string;
  textSecondary: string;
  divider: string;
}

export function getThemeColors(theme: Theme): ThemeColors {
  switch (theme) {
    case "light":
      return {
        primary: LIVEVIEW_BRAND.accent,
        bgDefault: "#f6f3ee",
        bgPaper: "#fffdf9",
        textPrimary: "#242129",
        textSecondary: "#706b73",
        divider: "#e2ddd5",
      };
    case "sepia":
      // Warm cream for long-form reading (~25% lower radiance than white).
      // Brown text on cream keeps ~7:1 contrast without the glare of black.
      return {
        primary: LIVEVIEW_BRAND.accent,
        bgDefault: "#f3ecdf",
        // Keep raised chrome recognisably warm. The previous near-white paper
        // washed out large surfaces such as the spatial contents rail.
        bgPaper: "#f7efe3",
        textPrimary: "#453c35",
        textSecondary: "#74685f",
        divider: "#d8c9b2",
      };
    case "dark":
      return {
        primary: LIVEVIEW_BRAND.iconPagePlum,
        bgDefault: "#11131a",
        bgPaper: "#1a1d26",
        textPrimary: "#f2efe9",
        textSecondary: "#a4a1aa",
        divider: "#30343e",
      };
    case "night":
      // Warm, low-blue-light dark for night reading; off-white (not pure
      // white) text to avoid halation, amber accent instead of cool blue.
      return {
        primary: LIVEVIEW_BRAND.iconPagePlum,
        bgDefault: "#191715",
        bgPaper: "#24211d",
        textPrimary: "#e5ddd1",
        textSecondary: "#a99d8f",
        divider: "#3a332c",
      };
    case "lavender":
      // Soft lavender light theme (Matrix's palette): a desaturated pinkish
      // violet page with a violet-600 accent — calm for long reading.
      return {
        primary: LIVEVIEW_BRAND.accent,
        bgDefault: "#f4f1f7",
        bgPaper: "#fcfafd",
        textPrimary: "#29232f",
        textSecondary: "#746a7e",
        divider: "#e3dce8",
      };
    case "plum":
      // Deep purple-black dark theme (Matrix's): reads as purple, not black,
      // with a violet-400 accent and soft off-white text.
      return {
        primary: LIVEVIEW_BRAND.iconPagePlum,
        bgDefault: "#171321",
        bgPaper: "#221c30",
        textPrimary: "#f0ebf7",
        textSecondary: "#afa2c0",
        divider: "#383047",
      };
  }
}

/** The MUI theme for a palette. Expensive; build it once per palette change. */
export function createReaderTheme(theme: Theme): MuiTheme {
  const colors = getThemeColors(theme);
  return createTheme({
    palette: {
      mode: isDarkTheme(theme) ? "dark" : "light",
      primary: {
        main: colors.primary,
      },
      background: {
        default: colors.bgDefault,
        paper: colors.bgPaper,
      },
      text: {
        primary: colors.textPrimary,
        secondary: colors.textSecondary,
      },
      divider: colors.divider,
    },
    typography: {
      fontFamily:
        'Inter, -apple-system, BlinkMacSystemFont, "Segoe UI", "Noto Sans", Helvetica, Arial, sans-serif',
      button: {
        textTransform: "none",
        fontWeight: 650,
        letterSpacing: "-0.01em",
      },
      h1: { fontWeight: 620, letterSpacing: "-0.045em" },
      h2: { fontWeight: 620, letterSpacing: "-0.04em" },
      h3: { fontWeight: 620, letterSpacing: "-0.035em" },
      h4: { fontWeight: 620, letterSpacing: "-0.03em" },
    },
    shape: { borderRadius: LIVEVIEW_RADII.control },
    components: {
      MuiCssBaseline: {
        styleOverrides: {
          body: {
            backgroundColor: colors.bgDefault,
          },
        },
      },
      // A tooltip is a POINTER-HOVER affordance — it has NO place on a touch
      // device, which can't hover. The bug it caused: tapping a control that
      // also opens a sheet (the nav ≡ "Menu", the settings gear) flashed its
      // tooltip ON TOP of the sheet it had just opened (tooltips portal at
      // zIndex.tooltip = 1500, above the modal band = 1300). disableTouchListener
      // alone was NOT enough — it only stops the long-press trigger; a plain
      // tap still focuses the button, and MUI's FOCUS listener then opens the
      // tooltip. The only root fix is to disable EVERY tooltip trigger on a
      // device that can't hover: on `(hover: none)` we turn off hover, focus
      // AND touch, so no tooltip can ever appear from any touch interaction —
      // the whole class of "tooltip floats over the sheet it opened" is gone,
      // in one place. A fine-pointer device (desktop mouse + keyboard) keeps
      // the full behaviour: hover shows tooltips, focus-visible shows them for
      // a11y. (Not a z-index/portal problem — MUI already portals; the fix is
      // to stop the OPEN, not chase the stacking. ui.md §7)
      MuiTooltip: {
        defaultProps: TOUCH_NO_HOVER
          ? {
            disableHoverListener: true,
            disableFocusListener: true,
            disableTouchListener: true,
          }
          : {},
      },
      // Touch ergonomics (ui.md §7): on a coarse pointer no interactive control
      // drops below the ~40px tap-target floor, even when size="small" is asked
      // for desktop density — "mobile never small". Desktop keeps the compact size.
      MuiIconButton: {
        styleOverrides: {
          root: {
            color: colors.textSecondary,
            transition:
              "background-color 140ms ease, color 140ms ease, transform 140ms ease",
            "@media (hover: hover)": {
              "&:hover": {
                color: colors.primary,
                backgroundColor: alpha(colors.primary, 0.08),
              },
            },
            "&:active": { transform: "scale(0.96)" },
          },
          sizeSmall: {
            "@media (pointer: coarse)": { width: 40, height: 40 },
          },
        },
      },
      MuiButton: {
        styleOverrides: {
          root: { borderRadius: LIVEVIEW_RADII.control },
          sizeSmall: { "@media (pointer: coarse)": { minHeight: 40 } },
        },
      },
      MuiOutlinedInput: {
        styleOverrides: {
          root: {
            borderRadius: LIVEVIEW_RADII.control,
            backgroundColor: colors.bgPaper,
          },
        },
      },
      // iOS WebKit zooms the whole page when a text field with a computed
      // font-size under 16px gains focus, and never zooms back out. The
      // app-wide font scale can take rem below that. Only editable inputs
      // need this floor: MUI also uses the input slot for a non-editable
      // Select div, whose value should keep following the app's font scale.
      MuiInputBase: {
        styleOverrides: {
          input: {
            "@media (pointer: coarse)": {
              "&:is(input, textarea)": { fontSize: "max(16px, 1rem)" },
            },
          },
        },
      },
      MuiSelect: {
        styleOverrides: {
          select: {
            "@media (pointer: coarse)": {
              minHeight: 44,
              boxSizing: "border-box",
              ".MuiInputBase-sizeSmall &": {
                paddingBlock: "max(8.5px, calc((44px - 1lh) / 2))",
              },
            },
          },
        },
      },
      MuiCard: {
        styleOverrides: {
          root: {
            backgroundImage: "none",
            borderColor: colors.divider,
          },
        },
      },
      MuiChip: {
        styleOverrides: {
          root: { borderRadius: LIVEVIEW_RADII.pill },
        },
      },
      MuiToggleButton: {
        styleOverrides: {
          sizeSmall: {
            "@media (pointer: coarse)": { minHeight: 40, minWidth: 40 },
          },
          // Selected state must be unmistakable in EVERY theme. MUI's default
          // selected look is only a ~8–16% action tint, which all but vanishes
          // on the dark/night palettes — the read/listen toggle (and the
          // language / theme-mode toggles) read almost the same whether on or
          // off. Give the selected segment a solid accent fill with a computed
          // contrast-text glyph, against a muted (text.secondary) unselected
          // segment: clearly "you-are-here", contrast-safe on all four
          // palettes, without becoming a saturated bar (ui.md §6 — the accent
          // already encodes which app you're in). MUI derives `primary.dark`
          // and `primary.contrastText` from the per-theme `primary.main`, so
          // this stays correct as the palette changes.
          root: ({ theme }) => ({
            color: theme.palette.text.secondary,
            "&.Mui-selected": {
              color: theme.palette.primary.contrastText,
              backgroundColor: theme.palette.primary.main,
              "&:hover": {
                backgroundColor: theme.palette.primary.dark,
              },
            },
          }),
        },
      },
    },
  });
}
