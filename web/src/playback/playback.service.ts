import { Context, Data, type Effect, type Scope, type Stream } from "effect";
import type { ReadableStore, Store } from "@/_store/store.domain.ts";
import type { BookAudioPlan } from "@/audio/book-plan.domain.ts";
import type { AudioReadAlong, AudioTime } from "@/audio/playback.domain.ts";
import type { AudioCacheState } from "@/audio/preload.domain.ts";
import type {
  SpeechCatalog,
  SpeechConfig,
  SpeechPreparation,
} from "@/audio/voice-model.domain.ts";
import type { TreeNode } from "@/types/content.domain.ts";
import type { PlaybackCommands, PlaybackTransport } from "./playback.domain.ts";
import type { SpeechScope, SpeechTarget } from "./speech-form.domain.ts";

/** This device's audio engine. Each store notifies on its own, so a reader of
 *  one is never woken by another: the clock ticks four times a second, the
 *  read-along once per sentence, the transport on a user action. */
export class Playback extends Context.Service<Playback, {
  readonly transport: ReadableStore<PlaybackTransport>;
  readonly readAlong: ReadableStore<AudioReadAlong>;
  readonly preparation: ReadableStore<SpeechPreparation | null>;
  readonly clock: ReadableStore<AudioTime>;
  /** Plain functions, not Effects: a tap must reach `play()` in its own task. */
  readonly commands: PlaybackCommands;
}>()("liveview/Playback") {}

/** Book artwork from this device's content replica. The recover functions react
 *  to an image that failed to load; they return whether they retry it. */
export class Artwork extends Context.Service<Artwork, {
  readonly coverSrc: (slug: string) => string;
  readonly recoverCover: (image: HTMLImageElement, slug: string) => boolean;
  readonly cardBackdropSrc: (slug: string) => string;
  readonly recoverCardBackdrop: (image: HTMLImageElement, slug: string) => boolean;
}>()("liveview/Artwork") {}

/** Time of day, once a second, for "waited 0:12" labels. */
export class WaitingClock extends Context.Service<WaitingClock, {
  readonly now: ReadableStore<number>;
}>()("liveview/WaitingClock") {}

/** The server is too old, or has no speech policies for this rendition. */
export class SpeechPoliciesUnavailable
  extends Data.TaggedError("SpeechPoliciesUnavailable")<{}> {}
/** A pronunciation line is not `word = pronunciation`. Nothing was sent. */
export class InvalidPronunciation extends Data.TaggedError("InvalidPronunciation")<{}> {}
/** A policy request failed; `message` is what the reader is shown. */
export class SpeechRequestFailed extends Data.TaggedError("SpeechRequestFailed")<{
  readonly message: string;
}> {}

/** The server's speech generation policies. */
export class SpeechPolicies extends Context.Service<SpeechPolicies, {
  readonly load: (
    target: SpeechTarget,
  ) => Effect.Effect<SpeechCatalog, SpeechPoliciesUnavailable | SpeechRequestFailed>;
  /** Replace one scope. The updated catalog, or null if it cannot be read back. */
  readonly save: (
    target: SpeechTarget,
    scope: SpeechScope,
    config: SpeechConfig,
  ) => Effect.Effect<SpeechCatalog | null, SpeechRequestFailed>;
}>()("liveview/SpeechPolicies") {}

/** Audio files on this device: what is cached, and the work that fills the
 *  cache. The scoped Effects run until their scope closes. */
export class OfflineAudio extends Context.Service<OfflineAudio, {
  /** Whether this device can keep audio files at all; fixed by the platform. */
  readonly available: boolean;
  readonly cacheStates: ReadableStore<ReadonlyMap<string, AudioCacheState>>;
  /** Refreshed contents of a book, with the synthesis state of its chapters. */
  readonly contents: (
    initial: TreeNode[],
    book: string,
    rendition: string,
  ) => Stream.Stream<TreeNode[]>;
  /** The voice chosen on this device for one edition. */
  readonly voicePreference: (
    book: string | undefined,
    rendition: string,
    lang: string,
  ) => ReadableStore<string | null>;
  /** Try the files whose download failed again. */
  readonly retryFailed: Effect.Effect<void>;
  readonly preload: (plan: BookAudioPlan) => Effect.Effect<never, never, Scope.Scope>;
  readonly syncLibrary: Effect.Effect<never, never, Scope.Scope>;
}>()("liveview/OfflineAudio") {}

/** The sleep timer that each new listening session starts with. */
export class SleepDefault extends Context.Service<SleepDefault, {
  /** 0 is off. Shared by the reader's devices, and kept while offline. */
  readonly minutes: Store<number>;
}>()("liveview/SleepDefault") {}

export type PlaybackServices =
  | Artwork
  | OfflineAudio
  | Playback
  | SleepDefault
  | SpeechPolicies
  | WaitingClock;
