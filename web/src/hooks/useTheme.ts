import { useAtom, useAtomValue } from "@effect/atom-react";
import { useEffect, useMemo, useRef } from "react";
import type { Theme as MuiTheme } from "@mui/material/styles";
import { LIVEVIEW_BRAND } from "@/brand";
import { createReaderTheme, getThemeColors } from "@/settings/reader-theme.ts";
import { theme as resolvedTheme, themeMode, themeVariant } from "@/settings/settings.model.ts";
import type { Theme, ThemeMode, ThemeVariant } from "@/types/settings.domain";
import { isDarkTheme } from "@/types/settings.domain";

// Keep the iOS standalone status bar (and Android's) in sync with the active
// theme. With apple-mobile-web-app-status-bar-style="default", iOS paints the
// status bar background with this colour and auto-picks a contrasting glyph
// colour, so light themes get dark icons and vice versa.
function applyThemeColor(color: string): void {
  // iOS standalone PWAs frequently ignore an in-place `content` mutation of an
  // existing <meta name="theme-color"> — the status bar keeps the colour it read
  // at launch. REPLACING the node (remove every copy, insert a fresh one) is the
  // workaround that nudges iOS to re-read it on a runtime theme switch. (On a
  // hard-limit iOS build the status bar still only updates on relaunch; the rest
  // of the chrome recolours instantly via the MUI theme regardless.)
  const head = globalThis.document.head;
  head.querySelectorAll('meta[name="theme-color"]').forEach((m) => {
    m.remove();
  });
  const meta = globalThis.document.createElement("meta");
  meta.setAttribute("name", "theme-color");
  meta.setAttribute("content", color);
  head.appendChild(meta);
}

interface UseThemeResult {
  /** The resolved flat theme (variant + mode → one of the 4 palettes). */
  theme: Theme;
  muiTheme: MuiTheme;
  variant: ThemeVariant;
  mode: ThemeMode;
  setVariant: (v: ThemeVariant) => void;
  setMode: (m: ThemeMode) => void;
}

export function useTheme(): UseThemeResult {
  const [variant, setVariant] = useAtom(themeVariant);
  const [mode, setMode] = useAtom(themeMode);
  const theme = useAtomValue(resolvedTheme);
  // Latest resolved theme for the foreground re-check below (runs from a
  // listener registered once, so it can't close over the render-time value).
  const themeRef = useRef(theme);
  themeRef.current = theme;

  // When the app returns to the foreground, re-assert the status-bar colour: a
  // standalone PWA routinely drops the runtime value across a background /
  // foreground, leaving the status bar on the launch colour. (The settings
  // service re-reads the OS scheme on the same events.)
  useEffect(() => {
    const onResume = (): void => {
      if (document.visibilityState !== "visible") return;
      applyThemeColor(getThemeColors(themeRef.current).bgPaper);
    };
    document.addEventListener("visibilitychange", onResume);
    window.addEventListener("pageshow", onResume);
    return () => {
      document.removeEventListener("visibilitychange", onResume);
      window.removeEventListener("pageshow", onResume);
    };
  }, []);

  // Apply the resolved theme to the document (data attrs + iOS status-bar colour).
  useEffect(() => {
    document.documentElement.setAttribute("data-theme", theme);
    // A theme-agnostic light/dark flag for CSS that only cares about the scheme
    // (e.g. the dark-mode image plate in markdown.css).
    const dark = isDarkTheme(theme);
    document.documentElement.setAttribute(
      "data-color-scheme",
      dark ? "dark" : "light",
    );
    // Also set the CSS `color-scheme` PROPERTY (not just the data-attr). Without
    // it WKWebView treats the page as light, so native controls AND any text that
    // inherits the UA *initial* color render with light-mode defaults (black) — on
    // a dark theme that's dark-on-dark = washed-out chrome (the bundled-app "theme
    // looks faint" report). This makes the UA defaults track the active theme.
    document.documentElement.style.colorScheme = dark ? "dark" : "light";
    // Paint the ROOT element with the theme background too. MUI CssBaseline only
    // colours <body>; the WKWebView's own backing is WHITE by default, so any
    // region the body doesn't cover — notably the bottom safe-area / home-indicator
    // strip under the bottom navbar — showed the white webview through (a light bar
    // washing out its text in dark mode, only in the bundled local-origin app).
    // Colouring documentElement (html) seals that gap.
    const c = getThemeColors(theme);
    document.documentElement.style.backgroundColor = c.bgDefault;
    // Markdown is rendered by authored CSS outside MUI's `sx` token resolver.
    // Publish the page surface once so its centred column never falls back to a
    // hard-coded white card on tinted light themes.
    document.documentElement.style.setProperty("--lv-page-bg", c.bgDefault);
    // Publish the bar surface + foreground as CSS vars, computed HERE in JS where
    // the active theme is unambiguous. The shared NavShell's bottom bar reads these
    // instead of `theme.palette.*`, because its MUI palette.mode was resolving to
    // LIGHT in the bundled app even in dark mode → a near-white bar with washed
    // text. Driving the bar from data-color-scheme-correct vars bypasses that.
    document.documentElement.style.setProperty("--lv-bar-bg", c.bgPaper);
    document.documentElement.style.setProperty("--lv-bar-fg", c.textPrimary);
    document.documentElement.style.setProperty(
      "--lv-bar-fg-dim",
      c.textSecondary,
    );
    // The contents rail is rendered by the app but sits inside the shared
    // navigation shell. Publish its resolved surface explicitly so it cannot
    // fall back to the shell's default-light context in a bundled WebView.
    // MUI remains the fallback for isolated renders and tests.
    document.documentElement.style.setProperty("--lv-nav-bg", c.bgPaper);
    document.documentElement.style.setProperty("--lv-nav-fg", c.textPrimary);
    document.documentElement.style.setProperty(
      "--lv-nav-fg-dim",
      c.textSecondary,
    );
    document.documentElement.style.setProperty("--lv-nav-divider", c.divider);
    document.documentElement.style.setProperty("--lv-accent", c.primary);
    document.documentElement.style.setProperty(
      "--lv-brand-navy",
      LIVEVIEW_BRAND.navy,
    );
    document.documentElement.style.setProperty(
      "--lv-brand-plum",
      LIVEVIEW_BRAND.plum,
    );
    document.documentElement.style.setProperty(
      "--lv-activity",
      LIVEVIEW_BRAND.activity,
    );
    // bgPaper is the mobile top nav-bar surface, so the status bar reads as a
    // seamless extension of it.
    applyThemeColor(c.bgPaper);
  }, [theme]);

  const muiTheme = useMemo(() => createReaderTheme(theme), [theme]);

  return { theme, muiTheme, variant, mode, setVariant, setMode };
}
