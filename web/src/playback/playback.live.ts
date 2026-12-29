import { Effect, Layer, Queue, Stream } from "effect";
import { bookAudioStore, requestBookAudio } from "@/audio/book-audio.ts";
import { startBookPreload } from "@/audio/book-preload.ts";
import { audioCacheAvailable, audioCacheStates, retryAudioDownloads } from "@/audio/cache.ts";
import { voicePreferenceStore, watchContents } from "@/audio/contents.ts";
import { startLibraryAudioSync } from "@/audio/library-sync.ts";
import { allowMobileData } from "@/audio/mobile-data.ts";
import { sleepDefaultMinutes } from "@/audio/sleep-default.ts";
import { loadSpeechPolicies, saveSpeechPolicy } from "@/audio/speech-policies.ts";
import {
  cardBackdropSrc,
  coverSrc,
  recoverCardBackdropImage,
  recoverCoverImage,
} from "@/native-sync";
import type { TreeNode } from "@/types/content.domain.ts";
import { enginePort } from "./engine-port.ts";
import {
  Artwork,
  BookNarration,
  OfflineAudio,
  Playback,
  SleepDefault,
  SpeechPolicies,
  SpeechPoliciesUnavailable,
  SpeechRequestFailed,
  WaitingClock,
} from "./playback.service.ts";
import { waitingClock } from "./waiting-clock.ts";

/** Runs from acquisition until the scope closes. */
const running = (start: () => () => void) =>
  Effect.andThen(
    Effect.acquireRelease(Effect.sync(start), (stop) => Effect.sync(stop)),
    Effect.never,
  );

const SpeechPoliciesLive = Layer.succeed(SpeechPolicies, {
  load: (target) =>
    Effect.flatMap(
      Effect.tryPromise({
        try: () => loadSpeechPolicies(target),
        catch: (cause) => new SpeechRequestFailed({ message: String(cause) }),
      }),
      (catalog) => catalog ? Effect.succeed(catalog) : Effect.fail(new SpeechPoliciesUnavailable()),
    ),
  save: (target, scope, config) =>
    Effect.tryPromise({
      try: () => saveSpeechPolicy(target, scope, config),
      catch: (cause) =>
        new SpeechRequestFailed({ message: cause instanceof Error ? cause.message : String(cause) }),
    }),
});

const OfflineAudioLive = Layer.sync(OfflineAudio, () => ({
  available: audioCacheAvailable(),
  cacheStates: audioCacheStates,
  contents: (initial, book, rendition) =>
    Stream.callback<TreeNode[]>((queue) =>
      running(() =>
        watchContents(initial, book, rendition, (tree) => Queue.offerUnsafe(queue, tree))
      )
    ),
  voicePreference: voicePreferenceStore,
  retryFailed: Effect.sync(retryAudioDownloads),
  allowMobileData: (book) => Effect.sync(() => allowMobileData(book)),
  preload: (plan) => running(() => startBookPreload(plan)),
  syncLibrary: running(startLibraryAudioSync),
}));

export const PlaybackLive = Layer.mergeAll(
  Layer.succeed(Playback, enginePort),
  Layer.succeed(SleepDefault, { minutes: sleepDefaultMinutes }),
  Layer.succeed(Artwork, {
    coverSrc,
    recoverCover: recoverCoverImage,
    cardBackdropSrc,
    recoverCardBackdrop: recoverCardBackdropImage,
  }),
  Layer.sync(WaitingClock, () => ({ now: waitingClock() })),
  Layer.succeed(BookNarration, {
    audio: bookAudioStore,
    request: (slug, request) => Effect.sync(() => requestBookAudio(slug, request)),
  }),
  SpeechPoliciesLive,
  OfflineAudioLive,
);
