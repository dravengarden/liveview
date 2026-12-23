// Rules for this device's reader preferences: how stored values are read back
// and how the theme axes resolve to one palette.

import {
  CONTENT_WIDTH_DEFAULT,
  CONTENT_WIDTH_MAX,
  CONTENT_WIDTH_MIN,
  FONT_SCALE_DEFAULT,
  FONT_SCALE_MAX,
  FONT_SCALE_MIN,
  LINE_HEIGHT_DEFAULT,
  LINE_HEIGHT_MAX,
  LINE_HEIGHT_MIN,
  type MenuBarSettings,
  type Theme,
  THEME_VARIANTS,
  type ThemeMode,
  type ThemeVariant,
} from "@/types/settings.domain";

export const DEFAULT_READING_LAYOUT: MenuBarSettings = {
  contentMaxWidth: CONTENT_WIDTH_DEFAULT,
  lineHeight: LINE_HEIGHT_DEFAULT,
  fontScale: FONT_SCALE_DEFAULT,
};

/** Coerce a stored value into a valid setting, falling back to `def` when it's
 *  missing or out of range. Crucial for migration: `contentMaxWidth` used to be
 *  an absolute reading-column width (hundreds–thousands of px) and is now a
 *  small left/right MARGIN (0–64). A stale large value (e.g. 1000) applied as
 *  `px` padding collapses the reading column to ~1 glyph wide, so any
 *  out-of-band value must snap back to the default rather than be trusted. */
function sanitize(n: unknown, min: number, max: number, def: number): number {
  const v = Number(n);
  return Number.isFinite(v) && v >= min && v <= max ? v : def;
}

/** Snap each axis of a stored layout to its valid range. */
export function sanitizeReadingLayout(parsed: Partial<MenuBarSettings>): MenuBarSettings {
  return {
    contentMaxWidth: sanitize(
      parsed.contentMaxWidth,
      CONTENT_WIDTH_MIN,
      CONTENT_WIDTH_MAX,
      DEFAULT_READING_LAYOUT.contentMaxWidth,
    ),
    lineHeight: sanitize(
      parsed.lineHeight,
      LINE_HEIGHT_MIN,
      LINE_HEIGHT_MAX,
      DEFAULT_READING_LAYOUT.lineHeight,
    ),
    fontScale: sanitize(
      parsed.fontScale,
      FONT_SCALE_MIN,
      FONT_SCALE_MAX,
      DEFAULT_READING_LAYOUT.fontScale,
    ),
  };
}

const VALID_VARIANTS: readonly string[] = ["classic", "warm", "purple"] satisfies ThemeVariant[];
const VALID_MODES: readonly string[] = ["auto", "light", "dark"] satisfies ThemeMode[];

export function parseThemeVariant(raw: string, fallback: ThemeVariant): ThemeVariant {
  return VALID_VARIANTS.includes(raw) ? raw as ThemeVariant : fallback;
}

export function parseThemeMode(raw: string, fallback: ThemeMode): ThemeMode {
  return VALID_MODES.includes(raw) ? raw as ThemeMode : fallback;
}

export interface ThemeAxes {
  readonly variant: ThemeVariant;
  readonly mode: ThemeMode;
}

/** Map a stored legacy flat-theme choice onto the (variant, mode) axes, so an
 *  existing install keeps its look on first load after the upgrade. */
export function legacyThemeAxes(raw: string | null): ThemeAxes {
  switch (raw) {
    case "light":
      return { variant: "classic", mode: "light" };
    case "dark":
      return { variant: "classic", mode: "dark" };
    case "sepia":
      return { variant: "warm", mode: "light" };
    case "night":
      return { variant: "warm", mode: "dark" };
    default:
      return { variant: "classic", mode: "auto" };
  }
}

/** Resolve the (variant, mode) pair to one flat theme. */
export function resolveTheme({ variant, mode }: ThemeAxes, systemDark: boolean): Theme {
  const effective = mode === "auto" ? (systemDark ? "dark" : "light") : mode;
  return THEME_VARIANTS[variant][effective];
}
