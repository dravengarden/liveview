import { Atom } from "effect/reactivity";
import { serviceAtom, storeAtom } from "@/app/store-atom.ts";
import { Effect } from "effect";
import { createTranslate, type Language, type Translate } from "./i18n.domain.ts";
import { I18n } from "./i18n.service.ts";

export interface I18nValue {
  readonly lang: Language;
  readonly setLang: (lang: Language) => void;
  readonly t: Translate;
}

const service = serviceAtom("i18n", I18n);
const language = storeAtom("ui language", Effect.map(I18n, (s) => s.language));

/** The active language with its lookup. One object per language, so a consumer
 *  re-renders on a language switch and at no other time. */
export const i18n: Atom.Atom<I18nValue> = Atom.make((get) => {
  const { messages, setLanguage } = get(service);
  const lang = get(language);
  return { lang, setLang: setLanguage, t: createTranslate(messages, lang) };
});
