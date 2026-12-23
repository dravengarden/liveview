import { loadAllServerSettings, putServerSetting } from "@/syncBackends";

export type BookPref = { rendition?: string; lang?: string };
export type BookPrefsRecord = Record<string, BookPref>;

// Per-book card state, SERVER-side (cross-device, survives a reload): which
// rendition (read/listen) and which language edition the book was last opened
// in. Keyed by slug; hydrated from /api/settings (`book.<slug>.{rendition,lang}`)
// and written on every switch. The per-rendition reading position is already
// server-side (it's keyed by chapter path, and text vs audio chapters differ).
export interface BookPrefs {
  readonly of: (slug: string) => BookPref | undefined;
  readonly save: (slug: string, patch: BookPref) => void;
  readonly load: () => void;
}

export function createBookPrefs(): BookPrefs {
  let prefs: BookPrefsRecord = {};
  return {
    of: (slug) => prefs[slug],
    save: (slug, patch) => {
      prefs = { ...prefs, [slug]: { ...prefs[slug], ...patch } };
      if (patch.rendition !== undefined) void putServerSetting(`book.${slug}.rendition`, patch.rendition);
      if (patch.lang !== undefined) void putServerSetting(`book.${slug}.lang`, patch.lang);
    },
    load: () => {
      void loadAllServerSettings().then((settings) => {
        const next: BookPrefsRecord = {};
        for (const [key, value] of Object.entries(settings)) {
          const m = /^book\.(.+)\.(rendition|lang)$/.exec(key);
          if (m?.[1] && m[2]) (next[m[1]] ??= {})[m[2] as keyof BookPref] = value;
        }
        prefs = next;
      });
    },
  };
}
