// The two rules that keep the reader and the playback engine together.
//
// View → engine: opening an audiobook chapter makes the engine play it. Only
// view-led changes trigger this (opening a book, a Contents tap, a deep link,
// back/forward); the caller must not re-run it when the engine changes
// chapter, or the view (still on the old chapter) would drag the engine back
// while the engine → view rule moves the view forward, forever.
//
// Engine → view: when the engine advances to the next chapter while the
// reader was following it (same book, same rendition, same chapter), the
// reader moves with it. When the reader is somewhere the engine is not, it is
// never hijacked.

import type { NowPlaying } from "@/audio/playback.domain";
import { bookSlugOf } from "./location.domain.ts";

export interface ReaderView {
  slug: string | null;
  /** The rendition the reader shows (text or audio). */
  rendition: string | undefined;
  path: string | null;
}

export interface PlayingChapter {
  bookSlug: string;
  rendition: string;
  chapterPath: string;
  lang: string;
}

/** Whether the engine should load the chapter the audiobook view shows. */
export function engineShouldLoad(
  view: ReaderView,
  spineReady: boolean,
  playingPath: string | null,
): boolean {
  return view.rendition === "audio" && view.path !== null && view.slug !== null &&
    spineReady && playingPath !== view.path;
}

export interface FollowStep {
  /** The chapter the view and engine last agreed on, or null. */
  synced: string | null;
  /** The chapter the view should move to, if any. */
  follow: PlayingChapter | null;
}

/** Engine → view: decide whether the reader follows the engine. */
export function followEngine(
  view: ReaderView,
  playing: PlayingChapter | null,
  synced: string | null,
): FollowStep {
  if (!playing || view.slug !== playing.bookSlug || view.rendition !== playing.rendition) {
    return { synced: null, follow: null };
  }
  if (view.path === playing.chapterPath) {
    return { synced: playing.chapterPath, follow: null };
  }
  // The reader went somewhere the engine is not: leave it there.
  if (synced !== view.path) return { synced, follow: null };
  return { synced: playing.chapterPath, follow: playing };
}

/** What the reader and the engine showed at one commit. */
export interface NarrationFrame {
  readonly page?: string | undefined;
  readonly rate?: number;
  readonly path: string | null;
  readonly nowPlaying: NowPlaying | null;
  readonly playing: boolean;
  readonly engineIdx: number;
  /** Seconds; frozen at 0 while the engine is not on this chapter. */
  readonly currentTime: number;
}

/** Whether the engine is reading the text chapter at `path`. */
export function narrates(nowPlaying: NowPlaying | null, path: string | null): nowPlaying is NowPlaying {
  return nowPlaying?.rendition === "text" && nowPlaying.chapterPath === path;
}

/** Whether the reader is on the audio page of the book the engine plays. */
export function onPlayingBook(
  nowPlaying: NowPlaying | null,
  view: { readonly path: string | null; readonly rendition: string },
): boolean {
  return nowPlaying !== null && view.path !== null && view.rendition === "audio" &&
    nowPlaying.bookSlug === bookSlugOf(view.path);
}
