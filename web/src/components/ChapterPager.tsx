import { useI18n } from "@/i18n";
import { type ChapterLink, ChapterPagerView } from "@/ui/ChapterPager.view.tsx";

export type { ChapterLink } from "@/ui/ChapterPager.view.tsx";

/** Previous/next chapter footer of the reading content, in the reader's language. */
export function ChapterPager(
  { prev, next, onNavigate }: {
    prev?: ChapterLink | undefined;
    next?: ChapterLink | undefined;
    onNavigate: (path: string) => void;
  },
): React.JSX.Element {
  const { t } = useI18n();
  return (
    <ChapterPagerView
      prev={prev}
      next={next}
      prevLabel={t("reader.prevPage")}
      nextLabel={t("reader.nextPage")}
      onNavigate={onNavigate}
    />
  );
}
