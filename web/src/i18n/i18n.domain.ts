// UI text lookup: which languages exist, and how a key becomes a string.

import type { Dict, Language } from "@/locales/registry.domain";

export {
  type Language,
  localeDescriptor,
  resolveLocale,
  UI_LOCALES,
} from "@/locales/registry.domain";

/** One string table per UI language. */
export type Messages = Readonly<Record<Language, Dict>>;

export type Translate = (
  key: string,
  vars?: Record<string, string | number>,
) => string;

/** Bind the lookup to a language. A key missing there falls back to English,
 *  then to the key itself, so a gap stays visible instead of blank. */
export function createTranslate(messages: Messages, language: Language): Translate {
  return (key, vars) => {
    let s = messages[language][key] ?? messages.en[key] ?? key;
    if (vars) {
      for (const [k, v] of Object.entries(vars)) {
        s = s.replace(`{${k}}`, String(v));
      }
    }
    return s;
  };
}
