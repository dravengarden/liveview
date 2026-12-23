// What one shelf card says.

import type { Translate } from "@/i18n/i18n.domain.ts";
import { resumableLibraryProgress } from "@/libraryHome.domain.ts";
import {
  type BookSearchMatch,
  type HighlightSegment,
  matchContext,
  splitHighlight,
} from "@/librarySearch.domain.ts";
import type { BookProgress, ReadingProgress } from "@/types/content.domain.ts";
import type { ShelfEntry } from "./shelf.domain.ts";

export interface ShelfCardInput {
  readonly entry: ShelfEntry;
  readonly progress: BookProgress | undefined;
  readonly generating: boolean;
  /** The denser card of the Continue section. */
  readonly resumeOnly: boolean;
  /** The user folder's path; undefined while the authored collection stands in. */
  readonly folder: string | undefined;
  /** Present while searching: what matched, for highlighting. */
  readonly match: BookSearchMatch | undefined;
  /** Offline with nothing of this book downloaded. */
  readonly unavailableOffline: boolean;
}

export interface ShelfCardText {
  readonly title: readonly HighlightSegment[];
  readonly byline: readonly (readonly HighlightSegment[])[];
  readonly resumeLine: string | undefined;
  readonly note: {
    readonly segments: readonly HighlightSegment[];
    readonly accent: boolean;
  } | undefined;
  readonly generatingLabel: string | undefined;
  /** The rendition a Continue card opens. */
  readonly resumeKind: "text" | "audio" | undefined;
}

/** Book-level progress (how far through the spine), not the in-chapter scroll,
 *  so resuming at the top of a late chapter does not read 0%. */
const percent = (track: ReadingProgress): number =>
  Math.min(100, Math.max(0, Math.round(track.fraction * 100)));

export function shelfCardText(
  { entry, progress, generating, resumeOnly, folder, match, unavailableOffline }: ShelfCardInput,
  t: Translate,
): ShelfCardText {
  const { book, category } = entry;
  const text = progress?.text;
  const audio = progress?.audio;
  const resumable = resumableLibraryProgress(book, progress);
  // The "continue" line resumes the most recently opened rendition.
  const resume = resumeOnly
    ? resumable?.track
    : text && audio
    ? (text.updatedAt >= audio.updatedAt ? text : audio)
    : (text ?? audio);

  const highlights = match?.highlights;
  const byline: HighlightSegment[][] = [];
  // With a user library the folder path replaces the manifest collection.
  const place = folder ?? book.collection;
  if (place) {
    byline.push(
      splitHighlight(place, folder !== undefined ? highlights?.directory : highlights?.collection),
    );
  }
  if (book.author) byline.push(splitHighlight(book.author, highlights?.author));
  if (byline.length === 0) {
    byline.push(
      splitHighlight(t(category === "docs" ? "landing.docsBadge" : "landing.bookBadge"), undefined),
    );
  }

  // Why this result matched, when the title does not show it; else the
  // description. Offline, that line says why the card is dimmed, so the card
  // keeps its height.
  const context = match ? matchContext(book, match) : null;
  const description = unavailableOffline ? t("landing.notDownloaded") : book.description;
  const note = context
    ? {
      segments: splitHighlight(context.text, context.ranges),
      accent: context.kind === "tags",
    }
    : !resume && description
    ? { segments: splitHighlight(description, undefined), accent: false }
    : undefined;

  return {
    title: splitHighlight(book.label, highlights?.label),
    byline,
    resumeLine: resume &&
      `${t("landing.continue", { chapter: resume.chapterLabel })}${
        book.manifest ? ` · ${percent(resume)}%` : ""
      }`,
    note,
    generatingLabel: generating ? t("landing.generatingAudio") : undefined,
    resumeKind: resumable?.kind,
  };
}
