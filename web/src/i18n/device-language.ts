import type { Context } from "effect";
import { memoryStore } from "@/_store/store.domain.ts";
import { en } from "@/locales/en.ts";
import { zh } from "@/locales/zh.ts";
import { type Language, localeDescriptor, resolveLocale } from "./i18n.domain.ts";
import type { I18n } from "./i18n.service.ts";

const LANG_KEY = "lv-lang";

function detectLanguage(): Language {
  const stored = localStorage.getItem(LANG_KEY);
  return resolveLocale(stored) ?? resolveLocale(navigator.language) ?? "en";
}

const applyToDocument = (language: Language): void => {
  document.documentElement.lang = localeDescriptor(language).htmlLang;
};

/** The stored or detected UI language, applied to the document. */
export function deviceLanguage(): Context.Service.Shape<typeof I18n> {
  const language = memoryStore(detectLanguage());
  applyToDocument(language.get());
  return {
    messages: { en, zh },
    language,
    setLanguage: (next) => {
      language.set(next);
      applyToDocument(next);
      // Also written when `next` was already the detected language: choosing it
      // is what makes it stick if the system language changes later.
      localStorage.setItem(LANG_KEY, next);
    },
  };
}
