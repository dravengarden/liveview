import { valueFixture } from "@construct/core";
import { memoryStore } from "@/_store/store.domain.ts";
import { en } from "@/locales/en.ts";
import { zh } from "@/locales/zh.ts";
import type { Language, Messages } from "./i18n.domain.ts";
import { I18n } from "./i18n.service.ts";

// Pure values, so a story's own choice replaces the one from the preview. The
// language is picked by picking a Fixture; `setLanguage` stays inert, or a
// switch in one story would leak into the next.
const speaking = (language: Language, messages: Messages = { en, zh }) =>
  valueFixture(I18n, {
    messages,
    language: memoryStore(language),
    setLanguage: () => undefined,
  });

export const English = speaking("en");
export const Chinese = speaking("zh");

/** Every string several times its length, to expose layouts that only fit
 *  the shipped translations. */
export const Verbose = speaking("en", {
  en: Object.fromEntries(
    Object.entries(en).map(([key, text]) => [key, Array(6).fill(text).join(" ")]),
  ),
  zh,
});
