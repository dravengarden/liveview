import { useI18n } from "@/i18n";
import {
  SearchFieldView,
  type SearchFieldViewProps,
} from "@/ui/SearchField.view.tsx";

/** The library's global search field, in the reader's language. */
export function SearchField(
  props: Omit<SearchFieldViewProps, "labels">,
): React.JSX.Element {
  const { t } = useI18n();
  return (
    <SearchFieldView
      {...props}
      labels={{
        search: t("landing.searchLibrary"),
        clear: t("landing.searchClear"),
        hideKeyboard: t("landing.searchHideKeyboard"),
      }}
    />
  );
}
