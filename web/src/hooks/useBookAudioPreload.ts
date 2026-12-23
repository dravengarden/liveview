import { useAtomMount, useAtomValue } from "@effect/atom-react";
import { useMemo } from "react";
import { bookAudioPlan } from "@/audio/book-plan.domain.ts";
import { contentsAudio } from "@/audio/contents.domain";
import type { NowPlaying } from "@/audio/playback.domain";
import { bookContents, bookPreload, voicePreference } from "@/playback/playback.model.ts";
import type { TreeNode } from "@/types/content.domain";

/** Refreshes the open book's contents and preloads its audio, nearest to the
 *  listener first. Returns the refreshed contents. */
export function useBookAudioPreload(
  initial: TreeNode[], book: string | null, rendition: string, lang: string,
  path: string | null, nowPlaying: NowPlaying | null, playing: boolean,
): TreeNode[] {
  // Synthesis updates also feed the downloader while the contents drawer is shut.
  const tree = useAtomValue(
    useMemo(() => bookContents(initial, book, rendition), [initial, book, rendition]),
  );
  const preference = useAtomValue(
    useMemo(() => voicePreference(book, rendition, lang), [book, rendition, lang]),
  );
  const matching = nowPlaying?.bookSlug === book && nowPlaying?.rendition === rendition && nowPlaying?.lang === lang;
  const rows = useMemo(() => contentsAudio(tree, lang, preference,
    matching ? nowPlaying?.voice : undefined, matching ? nowPlaying?.chapterPath : undefined),
  [tree, lang, preference, matching, nowPlaying?.voice, nowPlaying?.chapterPath]);
  const focus = matching && playing ? nowPlaying!.chapterPath : path;
  // Synthesis polls may change unrelated voices/titles. Only a changed selected
  // identity should replace the running preload and interrupt its bounded inspection.
  useAtomMount(bookPreload(JSON.stringify(bookAudioPlan(rows, focus))));
  return tree;
}
