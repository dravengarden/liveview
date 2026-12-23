// The reader's app bar: where you are, and the two ways to listen.

import { useAtomValue } from "@effect/atom-react";
import type { ReactNode } from "react";
import { i18n } from "@/i18n/i18n.model.ts";
import { playbackCommands } from "@/playback/playback.model.ts";
import { ReaderActionsView, ReaderTitleView, UntranslatedView } from "./reader-bar.view.tsx";
import {
  openBook,
  openBookLabel,
  openChapterLabel,
  openLangs,
  readAloud,
  readerChapter,
  readerLocation,
  readerNavigation,
  readerPage,
  readingAloud,
} from "./reader.model.ts";

/** The open chapter and its book. A tap goes to the end of the page. */
export function ReaderTitleConnector(): ReactNode {
  const { t } = useAtomValue(i18n);
  const { scrollReaderBottom } = useAtomValue(readerPage);
  const chapter = useAtomValue(openChapterLabel);
  const book = useAtomValue(openBookLabel);
  return (
    <ReaderTitleView
      title={chapter || book}
      // A document whose chapter IS the book name does not repeat it.
      subtitle={chapter && chapter !== book ? book : undefined}
      label={t("app.scrollBottom")}
      onPress={scrollReaderBottom}
    />
  );
}

/**
 * Two ORTHOGONAL axes, never conflated into one button (the v181 mistake):
 *
 *  🗣 read-aloud: VOICE the current rich-text page in place (TTS + in-place
 *     highlight, with the shared playback bar). Always means exactly this; never
 *     navigates. Tapping while active stops it. Shown on any text edition, so a
 *     book that ALSO has a curated audiobook can still be read aloud in place.
 *
 *  🎧 audiobook: the EDITION switch text ⇄ curated audiobook page. Only when
 *     the book offers both renditions (the audiobook is a separate spine with
 *     its own audio; switching is navigation, not "voice this page").
 */
export function ReaderActionsConnector(): ReactNode {
  const { t } = useAtomValue(i18n);
  const { path, rendition } = useAtomValue(readerLocation);
  const renditions = useAtomValue(openBook)?.renditions ?? [];
  const { switchRendition } = useAtomValue(readerNavigation);
  const speak = useAtomValue(readAloud);
  const { stop } = useAtomValue(playbackCommands);
  const speaking = useAtomValue(readingAloud);

  const hasText = renditions.some((r) => r.kind === "text");
  const hasAudio = renditions.some((r) => r.kind === "audio");
  const listening = rendition === "audio";
  if (path === null) return null;
  return (
    <ReaderActionsView
      readAloud={rendition === "text" && hasText
        ? {
          label: t(speaking ? "audiobook.stopReadAloud" : "audiobook.readAloud"),
          active: speaking,
          onPress: speaking ? stop : speak,
        }
        : undefined}
      audiobook={hasAudio && hasText
        ? {
          label: t(listening ? "audiobook.read" : "audiobook.open"),
          active: listening,
          onPress: () => switchRendition(listening ? "text" : "audio"),
        }
        : undefined}
    />
  );
}

/** Says so when the chapter is not available in the chosen language. */
export function UntranslatedConnector(): ReactNode {
  const { t } = useAtomValue(i18n);
  const { untranslated } = useAtomValue(readerChapter);
  const langs = useAtomValue(openLangs);
  if (!untranslated) return null;
  const label = (code: string): string => langs.find((l) => l.lang === code)?.label ?? code;
  return (
    <UntranslatedView
      text={t("content.untranslated", {
        lang: label(untranslated.requested),
        fallback: label(untranslated.shown),
      })}
    />
  );
}
