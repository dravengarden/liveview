import { splitHighlight, type TextRange } from "@/librarySearch.domain";
import { SearchHighlight } from "@/ui/SearchHighlight.view.tsx";

/** Text with the ranges a search matched emphasized. */
export function Highlighted(
  { text, ranges }: {
    text: string;
    ranges: readonly TextRange[] | undefined;
  },
): React.JSX.Element {
  return <SearchHighlight segments={splitHighlight(text, ranges)} />;
}
