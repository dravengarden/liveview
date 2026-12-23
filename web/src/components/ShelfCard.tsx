import { memo } from "react";
import type { Book, BookProgress, ReadingProgress } from "@/types";
import type { useI18n } from "@/i18n";
import {
  type BookSearchMatch,
  matchContext,
  splitHighlight,
} from "@/librarySearch";
import { resumableLibraryProgress } from "@/libraryHome";
import { ShelfCardView } from "@/ui/ShelfCard.view.tsx";

/** The shelf splits into three mutually-exclusive kinds, each with its own card
 *  treatment and filter chip. A `book.toml` book that ships an audio rendition
 *  is an "audiobook" — it still carries text, but the listen affordance is its
 *  defining feature on the shelf, so it gets the headphones card and lives under
 *  the 有声书 filter (not double-counted under books). A `book.toml` book with no
 *  audio is a plain "book"; a raw `[[book]]`/`[[mount]]` tree is "docs". */
export type Category = "book" | "audiobook" | "docs";

/** A single shelf card — ONE per book. A book that ships both text and audio is
 *  a single "book" card with an audio badge (`hasAudio`); it opens in whichever
 *  rendition you last used (the in-book navbar switches between them). An
 *  audio-ONLY book is an "audiobook" card; a raw `[[book]]`/`[[mount]]` tree is
 *  a "docs" card. */
export interface ShelfEntry {
  book: Book;
  category: Category;
  hasAudio: boolean;
  hasText: boolean;
}

export function shelfEntries(books: Book[]): ShelfEntry[] {
  const out: ShelfEntry[] = [];
  for (const b of books) {
    const audio = b.renditions.some((r) => r.kind === "audio");
    const text = b.renditions.some((r) => r.kind === "text");
    const category: Category = !b.manifest
      ? "docs"
      : audio && !text
      ? "audiobook"
      : "book";
    out.push({ book: b, category, hasAudio: audio, hasText: text });
  }
  return out;
}

interface ShelfCardProps {
  book: Book;
  category: Category;
  hasText: boolean;
  hasAudio: boolean;
  progress: BookProgress | undefined;
  generating?: boolean;
  resumeOnly?: boolean;
  directoryLabel?: string | undefined;
  /** Present while searching: what matched, for highlighting. */
  match?: BookSearchMatch | undefined;
  onOpen: (slug: string, renditionKind?: string) => void;
  /** Offline with nothing of this book downloaded. */
  unavailableOffline?: boolean;
  t: ReturnType<typeof useI18n>["t"];
}

export const ShelfCard = memo(function ShelfCard({
  book: b,
  category,
  hasText,
  hasAudio,
  progress: bp,
  generating,
  resumeOnly = false,
  directoryLabel,
  match,
  onOpen,
  unavailableOffline = false,
  t,
}: ShelfCardProps): React.JSX.Element {
  // Progress is split by rendition: a text+audio book shows
  // BOTH a reading and a listening meter; single-rendition
  // books show just the one. The "continue" line resumes the
  // most-recently-opened rendition.
  const textP = bp?.text;
  const audioP = bp?.audio;
  // Book-level progress (how far through the spine), not
  // the in-chapter scroll — so resuming at the top of a
  // late chapter doesn't read 0%. See ReadingProgress.fraction.
  const pctOf = (r: ReadingProgress): number =>
    Math.min(
      100,
      Math.max(0, Math.round(r.fraction * 100)),
    );
  const context = match ? matchContext(b, match) : null;
  // With a user library the folder path replaces the manifest collection.
  const place = directoryLabel ?? b.collection;
  const byline = [
    place
      ? {
        text: place,
        ranges: directoryLabel !== undefined
          ? match?.highlights.directory
          : match?.highlights.collection,
      }
      : null,
    b.author ? { text: b.author, ranges: match?.highlights.author } : null,
  ].filter((part) => part !== null);
  const resumeMode = resumableLibraryProgress(b, bp);
  const resume = resumeOnly
    ? resumeMode?.track
    : textP && audioP
    ? (textP.updatedAt >= audioP.updatedAt ? textP : audioP)
    : (textP ?? audioP);
  const badge = t(
    category === "docs" ? "landing.docsBadge" : "landing.bookBadge",
  );
  const description = unavailableOffline
    ? t("landing.notDownloaded")
    : b.description;
  // Why this result matched, when the title does not show it; else the
  // description. Offline, that line says why the card is dimmed, so the card
  // keeps its height.
  const note = context
    ? {
      segments: splitHighlight(context.text, context.ranges),
      accent: context.kind === "tags",
    }
    : !resume && description
    ? { segments: splitHighlight(description, undefined), accent: false }
    : undefined;
  return (
    <ShelfCardView
      slug={b.slug}
      title={splitHighlight(b.label, match?.highlights.label)}
      byline={(byline.length ? byline : [{ text: badge, ranges: undefined }])
        .map((part) => splitHighlight(part.text, part.ranges))}
      resumeLine={resume
        ? `${t("landing.continue", { chapter: resume.chapterLabel })}${
          b.manifest ? ` · ${pctOf(resume)}%` : ""
        }`
        : undefined}
      note={note}
      generatingLabel={generating ? t("landing.generatingAudio") : undefined}
      resumeOnly={resumeOnly}
      unavailableOffline={unavailableOffline}
      onOpen={() => onOpen(b.slug, resumeOnly ? resumeMode?.kind : undefined)}
      textAction={hasText
        ? { label: t("landing.bookBadge"), onPress: () => onOpen(b.slug, "text") }
        : undefined}
      audioAction={hasAudio
        ? { label: t("landing.audiobookBadge"), onPress: () => onOpen(b.slug, "audio") }
        : undefined}
    />
  );
});
