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

export const THEME_MODES: readonly ThemeMode[] = ["auto", "light", "dark"];

/** The colours a palette swatch previews. */
export interface ThemeSwatch {
  readonly background: string;
  readonly accent: string;
}

const LIGHT_ACCENT = "#754b86";
const DARK_ACCENT = "#ae8dde";
const SWATCHES: Record<Theme, ThemeSwatch> = {
  light: { background: "#f6f3ee", accent: LIGHT_ACCENT },
  sepia: { background: "#f3ecdf", accent: LIGHT_ACCENT },
  lavender: { background: "#f4f1f7", accent: LIGHT_ACCENT },
  dark: { background: "#11131a", accent: DARK_ACCENT },
  night: { background: "#191715", accent: DARK_ACCENT },
  plum: { background: "#171321", accent: DARK_ACCENT },
};

/** Light half first, dark half second. */
export function variantSwatches(variant: ThemeVariant): readonly [ThemeSwatch, ThemeSwatch] {
  const { light, dark } = THEME_VARIANTS[variant];
  return [SWATCHES[light], SWATCHES[dark]];
}

// Discrete presets for the reading-layout dropdowns: a slider was fiddly on
// touch and a number field would pop the keyboard; a small set taps cleanly.
// Values mirror Matrix's latest, so the two apps' reading controls line up.
export const MARGIN_PRESETS: readonly number[] = [8, 12, 16, 20, 24, 32, 48];
export const LINE_HEIGHT_PRESETS: readonly number[] = [1.3, 1.4, 1.5, 1.6, 1.8, 2.0];
export const FONT_SCALE_PRESETS: readonly number[] = [
  0.55,
  0.6,
  0.65,
  0.7,
  0.75,
  0.8,
  0.85,
  0.9,
  1,
  1.1,
  1.25,
];

/** Snap a stored value (e.g. from the old slider) to the nearest preset, so a
 *  dropdown always shows something selected. */
export function nearestPreset(value: number, presets: readonly number[]): number {
  return presets.reduce(
    (a, b) => (Math.abs(b - value) < Math.abs(a - value) ? b : a),
    presets[0] ?? value,
  );
}

/** The server's narration queue for the whole library, in chapters. */
export interface NarrationQueueStatus {
  readonly paused: boolean;
  readonly total: number;
  readonly ready: number;
  readonly running: number;
  readonly waiting: number;
  readonly failed: number;
}
