// Entry point for components that are not split into Connector and View yet.
// Connectors read the `i18n` atom themselves; both see the same state.

import { useAtomValue } from "@effect/atom-react";
import { i18n, type I18nValue } from "./i18n.model.ts";

export { type Language, type Translate, UI_LOCALES as UI_LANGUAGES } from "./i18n.domain.ts";

export function useI18n(): I18nValue {
  return useAtomValue(i18n);
}
