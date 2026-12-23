import { persistent, tracked, trackedStream } from "@construct/runtime";
import { Effect, Stream } from "effect";
import { AsyncResult, Atom } from "effect/reactivity";
import { AppRuntime } from "@/app-runtime.ts";
import { serviceAtom, storeAtom } from "@/app/store-atom.ts";
import type { BookAudioPlan } from "@/audio/book-plan.domain.ts";
import type { TreeNode } from "@/types/content.domain.ts";
import {
  CLOSED_SHEET,
  openedSheet,
  type PlaybackSheetState,
} from "./playback-sheet.domain.ts";
import { Artwork, OfflineAudio, Playback, WaitingClock } from "./playback.service.ts";

/** Loaded chapter, queue, play state, rate, sleep timer and voices. */
export const playbackTransport = storeAtom(
  "playback transport",
  Effect.map(Playback, (s) => s.transport),
);

/** Sentences and the spoken index; changes once per sentence. */
export const playbackReadAlong = storeAtom(
  "playback read-along",
  Effect.map(Playback, (s) => s.readAlong),
);

/** The stage of a narration being prepared, or null. */
export const playbackPreparation = storeAtom(
  "playback preparation",
  Effect.map(Playback, (s) => s.preparation),
);

/** Position and duration; changes about four times a second while playing.
 *  Read it only where the moving value is on screen. */
export const playbackClock = storeAtom(
  "playback clock",
  Effect.map(Playback, (s) => s.clock),
);

/** The engine's commands. Call them directly in the event handler: going
 *  through `AppRuntime.fn` would let the runtime decide when they run, and iOS
 *  refuses a `play()` that leaves the task of the tap. */
export const playbackCommands = serviceAtom(
  "playback commands",
  Effect.map(Playback, (s) => s.commands),
);

/** The clock's store, for `useAudioTime`: a surface that is mounted but not
 *  shown reads the position without following it. */
export const playbackClockSource = serviceAtom(
  "playback clock source",
  Effect.map(Playback, (s) => s.clock),
);
export const waitingClockSource = serviceAtom(
  "waiting clock",
  Effect.map(WaitingClock, (s) => s.now),
);

export const artwork = serviceAtom("book artwork", Artwork);

/** The shared playback sheet. Presentation state of its own, so that opening it
 *  re-renders neither the library nor the reader. */
export const playbackSheet = Atom.make<PlaybackSheetState>(CLOSED_SHEET);
/** Written by any surface to open the sheet. */
export const openPlaybackSheet = Atom.writable(
  () => undefined,
  (ctx, _: void) => ctx.set(playbackSheet, openedSheet(ctx.get(playbackSheet))),
);

/** Cache state of the open book's audio files, by content hash. */
export const audioCacheStates = storeAtom(
  "audio cache states",
  Effect.map(OfflineAudio, (s) => s.cacheStates),
);

/** Mounted once by the app: keeps the offline audio library in sync. */
export const libraryAudioSync = persistent(AppRuntime.atom(
  tracked("sync offline audio library", Effect.flatMap(OfflineAudio, (s) => s.syncLibrary), true),
));

/** Mounted while a book is open. Keyed by the serialized plan, so a refresh that
 *  changes no selected file leaves the running preload alone. */
export const bookPreload = Atom.family((plan: string) =>
  persistent(AppRuntime.atom(
    tracked(
      "preload book audio",
      Effect.flatMap(OfflineAudio, (s) => s.preload(JSON.parse(plan) as BookAudioPlan)),
      true,
    ),
  ))
);

/** A book's contents, refreshed while it is read. Starts as `initial`. */
export function bookContents(
  initial: TreeNode[],
  book: string | null,
  rendition: string,
): Atom.Atom<TreeNode[]> {
  if (!book) return Atom.make(() => initial);
  const refreshed = persistent(AppRuntime.atom(
    trackedStream(
      "refresh book contents",
      Stream.unwrap(Effect.map(OfflineAudio, (s) => s.contents(initial, book, rendition))),
      true,
    ),
  ));
  return Atom.make((get) => AsyncResult.getOrElse(get(refreshed), () => initial));
}

export const voicePreference = (book: string | null, rendition: string, lang: string) =>
  storeAtom(
    "voice preference",
    Effect.map(OfflineAudio, (s) => s.voicePreference(book ?? undefined, rendition, lang)),
  );
