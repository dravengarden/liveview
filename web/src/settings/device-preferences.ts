import type { Context } from "effect";
import { memoryStore, persisted, type ReadableStore, type Store } from "@/_store/mod.ts";
import { DEFAULT_FONT_ID } from "@/fonts";
import type { MenuBarSettings, ThemeMode, ThemeVariant } from "@/types/settings.domain";
import {
  DEFAULT_READING_LAYOUT,
  legacyThemeAxes,
  parseThemeMode,
  parseThemeVariant,
  sanitizeReadingLayout,
} from "./settings.domain.ts";
import type { DevicePreferences } from "./settings.service.ts";

// On-disk formats predate the stores: the layout is JSON, the others are bare
// strings. Keep them, or existing installs lose their look.
const LAYOUT_KEY = "lv-settings";
const FONT_KEY = "lv-font";
const VARIANT_KEY = "lv-theme-variant";
const MODE_KEY = "lv-theme-mode";
const CONTENTS_COLLAPSED_KEY = "liveview-nav-collapsed";
const LEGACY_THEME_KEY = "lv-theme";

/** The OS colour scheme. A change made while the PWA is backgrounded never
 *  fires the media query's `change` event (the JS is suspended), so the scheme
 *  is also re-read whenever the page returns to the foreground. */
function systemDarkStore(): ReadableStore<boolean> {
  const query = (): MediaQueryList => window.matchMedia("(prefers-color-scheme: dark)");
  const initial = query();
  const store = memoryStore(initial.matches);
  initial.addEventListener("change", (event) => store.set(event.matches));
  const onResume = (): void => {
    if (document.visibilityState === "visible") store.set(query().matches);
  };
  document.addEventListener("visibilitychange", onResume);
  window.addEventListener("pageshow", onResume);
  return store;
}

/** Whether the contents are collapsed. The stored choice is read when a book
 *  opens, that is, when the first reader subscribes. Collapsing the contents in
 *  another window therefore leaves the book open in this one alone. */
function contentsCollapsedStore(): Store<boolean> {
  const stored = (): boolean => localStorage.getItem(CONTENTS_COLLAPSED_KEY) === "true";
  const shown = memoryStore(stored());
  let readers = 0;
  return {
    get: shown.get,
    subscribe: (listener) => {
      if (readers++ === 0) shown.set(stored());
      const unsubscribe = shown.subscribe(listener);
      return () => {
        readers--;
        unsubscribe();
      };
    },
    set: (next) => {
      shown.set(next);
      localStorage.setItem(CONTENTS_COLLAPSED_KEY, String(shown.get()));
    },
  };
}

/** This device's preferences, read from storage before the first paint. */
export function devicePreferences(): Context.Service.Shape<typeof DevicePreferences> {
  // Each axis starts from its legacy half until the reader touches it, which
  // writes the new key.
  const legacy = legacyThemeAxes(localStorage.getItem(LEGACY_THEME_KEY));
  return {
    readingLayout: persisted<MenuBarSettings>(LAYOUT_KEY, DEFAULT_READING_LAYOUT, {
      deserialize: (raw) => sanitizeReadingLayout(JSON.parse(raw) as Partial<MenuBarSettings>),
    }),
    readingFont: persisted<string>(FONT_KEY, DEFAULT_FONT_ID, {
      serialize: (v) => v,
      deserialize: (raw) => raw,
    }),
    themeVariant: persisted<ThemeVariant>(VARIANT_KEY, legacy.variant, {
      serialize: (v) => v,
      deserialize: (raw) => parseThemeVariant(raw, legacy.variant),
    }),
    themeMode: persisted<ThemeMode>(MODE_KEY, legacy.mode, {
      serialize: (v) => v,
      deserialize: (raw) => parseThemeMode(raw, legacy.mode),
    }),
    contentsCollapsed: contentsCollapsedStore(),
    systemDark: systemDarkStore(),
  };
}
