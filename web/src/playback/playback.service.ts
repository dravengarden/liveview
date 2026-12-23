import { Context } from "effect";
import type { ReadableStore } from "@/_store/store.domain.ts";
import type { AudioReadAlong, AudioTime } from "@/audio/playback.domain.ts";
import type { SpeechPreparation } from "@/audio/voice-model.domain.ts";
import type { PlaybackCommands, PlaybackTransport } from "./playback.domain.ts";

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

export type PlaybackServices = Playback;
