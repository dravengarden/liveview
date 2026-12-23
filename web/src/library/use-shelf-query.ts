import { useAtomValue } from "@effect/atom-react";
import { useDeferredValue } from "react";
import type { ShelfResults } from "./browse.domain.ts";
import { results, searchText } from "./library.model.ts";

/** The shelf for the text in the search field. It follows the typed text at low
 *  priority, so a large catalog never makes keystrokes or IME composition wait
 *  on matching and rendering. */
export function useShelfQuery(): { readonly query: string; readonly shelf: ShelfResults } {
  const query = useDeferredValue(useAtomValue(searchText));
  return { query, shelf: useAtomValue(results(query)) };
}
