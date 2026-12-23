// Reader appearance settings: the theme axes and the reading-layout ranges.

// Reading-oriented themes only (Day / Sepia / Dark / Night). The old
// code-editor schemes (solarized, dracula, nord, monokai, one-dark, gruvbox)
// were dropped — they read as IDE chrome, not a book.
export type Theme =
  | "light"
  | "sepia"
  | "lavender"
  | "dark"
  | "night"
  | "plum";

/** Explicit, not name-based: "sepia" and "lavender" are light themes with no
 *  "light" in their names, so a substring test misclassifies them (and would
 *  mis-gate the dark-mode figure plate in markdown.css). The single source of
 *  truth for every dark/light decision, including the dark
 *  `data-color-scheme` settings/page-style.ts sets. */
export function isDarkTheme(theme: Theme): boolean {
  return theme === "dark" || theme === "night" || theme === "plum";
}

/** The two independent theme axes (settings exposes them as two controls):
 *  a colour-palette VARIANT, each a light+dark pair, and a MODE that picks
 *  which half of the pair to use (auto = follow the OS). */
export type ThemeVariant = "classic" | "warm" | "purple";

export type ThemeMode = "auto" | "light" | "dark";

/** variant → its light/dark pair (the 6 flat themes are derived from these). */
export const THEME_VARIANTS: Record<
  ThemeVariant,
  { light: Theme; dark: Theme }
> = {
  classic: { light: "light", dark: "dark" },
  warm: { light: "sepia", dark: "night" },
  purple: { light: "lavender", dark: "plum" },
};

export interface VariantOption {
  value: ThemeVariant;
  label: string;
}

export const VARIANT_OPTIONS: VariantOption[] = [
  { value: "classic", label: "Classic" },
  { value: "warm", label: "Warm" },
  { value: "purple", label: "Purple" },
];

export interface MenuBarSettings {
  /** Horizontal reading MARGIN in px (left/right padding of the reading
   *  column). Unlike the old max-width this also works on a phone, where the
   *  viewport is already narrower than any sensible max-width. (Field name kept
   *  for storage back-compat; it no longer means a width.) */
  contentMaxWidth: number;
  /** Line height applied to markdown body content. */
  lineHeight: number;
  /** App-wide font-size multiplier (1 = unchanged). Applied as the root <html>
   *  font-size, so every rem/em surface scales together — the reading prose AND
   *  the MUI-Typography chrome — like Matrix. Fixed-px chrome (nav/icon buttons,
   *  the settings gear) stays put. */
  fontScale: number;
}

// Reading MARGIN range (px of left/right padding). A fixed column cap
// (READING_COLUMN_MAX) keeps desktop line-length comfortable; the margin then
// just adds side gutter, and on a phone it directly controls the side whitespace.
// Band matches Matrix's reading padding (8–48px).
export const CONTENT_WIDTH_MIN = 8;

export const CONTENT_WIDTH_MAX = 48;

export const CONTENT_WIDTH_STEP = 4;

export const CONTENT_WIDTH_DEFAULT = 16;

/** Fixed max width of the reading column (not user-controlled). */
export const READING_COLUMN_MAX = 900;

// Reading line-height band (matches Matrix 1.3–2).
export const LINE_HEIGHT_MIN = 1.3;

export const LINE_HEIGHT_MAX = 2.0;

export const LINE_HEIGHT_STEP = 0.1;

export const LINE_HEIGHT_DEFAULT = 1.8;

// App-wide font-size multiplier (1 = unchanged), applied as the root <html>
// font-size so every rem/em surface scales together — reading prose AND the
// MUI-Typography chrome — exactly like Matrix's useGlobalFontScale. Fixed-px
// chrome (nav/icon buttons, the settings gear) stays put by design. The clamp
// band is wider than the picker's presets so a hand-edited value is honoured
// while garbage snaps back to the default.
export const FONT_SCALE_MIN = 0.5;

export const FONT_SCALE_MAX = 2.0;

export const FONT_SCALE_DEFAULT = 1.0;
