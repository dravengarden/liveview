import { persistent, tracked } from "@construct/runtime";
import { Effect } from "effect";
import { Atom } from "effect/reactivity";
import { AppRuntime } from "@/app-runtime.ts";
import { serviceAtom, storeAtom, writableStoreAtom } from "@/app/store-atom.ts";
import {
  CLOSED_SHEET,
  openedSheet,
  type PlaybackSheetState,
} from "./playback-sheet.domain.ts";
import type { AudioRequest } from "@/audio/book-audio.domain.ts";
import {
  Artwork,
  BookNarration,
  OfflineAudio,
  Playback,
  SleepDefault,
  WaitingClock,
} from "./playback.service.ts";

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

/** The sleep timer of each new listening session, in minutes; 0 is off. */
export const sleepDefaultMinutes = writableStoreAtom(
  "default sleep timer",
  Effect.map(SleepDefault, (s) => s.minutes),
);

const keepsAudio = serviceAtom("audio cache", Effect.map(OfflineAudio, (s) => s.available));
const cacheStates = storeAtom(
  "audio cache states",
  Effect.map(OfflineAudio, (s) => s.cacheStates),
);
/** Cache state of the open book's audio files, by content hash; null on a device
 *  that cannot keep audio. */
export const audioCache = Atom.make((get) => get(keepsAudio) ? get(cacheStates) : null);
export const retryAudioDownloads = AppRuntime.fn((_: void) =>
  tracked("retry audio downloads", Effect.flatMap(OfflineAudio, (s) => s.retryFailed))
);
export const allowMobileAudio = AppRuntime.fn((book: string) =>
  tracked("allow audio on mobile data", Effect.flatMap(OfflineAudio, (s) => s.allowMobileData(book)))
);

/** The audio that the server makes for a book. */
export const bookAudio = Atom.family((slug: string) =>
  storeAtom("book audio", Effect.map(BookNarration, (s) => s.audio(slug)))
);
export const requestBookAudio = AppRuntime.fn((
  { slug, request }: { readonly slug: string; readonly request: AudioRequest },
) => tracked("request book audio", Effect.flatMap(BookNarration, (s) => s.request(slug, request))));

/** Mounted once by the app: keeps the offline audio library in sync. */
export const libraryAudioSync = persistent(AppRuntime.atom(
  tracked("sync offline audio library", Effect.flatMap(OfflineAudio, (s) => s.syncLibrary), true),
));
