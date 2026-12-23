// Where the engine meets the Playback service.
//
// The engine is a React provider (audio/player.tsx) that owns the <audio>
// element and all playback state; it stays the only owner. After each of its
// commits the bridge publishes the values it just rendered, by reference, and
// the port notifies the reader of whichever value changed.

import { memoryStore, type ReadableStore } from "@/_store/store.domain.ts";
import type { AudioReadAlong, AudioTime } from "@/audio/playback.domain.ts";
import type { SpeechPreparation } from "@/audio/voice-model.domain.ts";
import type { PlaybackCommands, PlaybackTransport } from "./playback.domain.ts";

export interface PublishedEngine {
  readonly player: PlaybackTransport & PlaybackCommands;
  readonly readAlong: AudioReadAlong;
  readonly preparation: SpeechPreparation | null;
  readonly clock: ReadableStore<AudioTime>;
}

export interface EnginePort {
  readonly transport: ReadableStore<PlaybackTransport>;
  readonly readAlong: ReadableStore<AudioReadAlong>;
  readonly preparation: ReadableStore<SpeechPreparation | null>;
  readonly clock: ReadableStore<AudioTime>;
  readonly commands: PlaybackCommands;
  publish(engine: PublishedEngine): void;
  /** The engine unmounted: forget it and return to the idle values. */
  detach(): void;
}

const IDLE_TRANSPORT: PlaybackTransport = {
  voices: [],
  voiceBusy: false,
  voiceError: null,
  nowPlaying: null,
  playing: false,
  buffering: false,
  loading: false,
  error: null,
  rate: 1,
  canPrev: false,
  canNext: false,
  queue: [],
  queueIndex: -1,
  sleepMinutes: 0,
  sleepRemainingMin: 0,
  syncNotice: null,
};
const IDLE_READ_ALONG: AudioReadAlong = {
  sentences: [],
  transcriptUnavailable: false,
  currentIdx: -1,
};
const IDLE_CLOCK: AudioTime = { currentTime: 0, duration: 0, currentProgress: 0 };

/** A store that reads through to another one attached later. It subscribes to
 *  the source only while it has subscribers itself, so an unwatched clock costs
 *  nothing per tick. */
function relay<T>(idle: T): ReadableStore<T> & { attach(next?: ReadableStore<T>): void } {
  const listeners = new Set<() => void>();
  let source: ReadableStore<T> | undefined;
  let stop: (() => void) | undefined;
  const notify = (): void => {
    for (const listener of listeners) listener();
  };
  const connect = (): void => {
    if (source && listeners.size > 0) stop ??= source.subscribe(notify);
  };
  const disconnect = (): void => {
    stop?.();
    stop = undefined;
  };
  return {
    get: () => source ? source.get() : idle,
    subscribe: (listener) => {
      listeners.add(listener);
      connect();
      return () => {
        listeners.delete(listener);
        if (listeners.size === 0) disconnect();
      };
    },
    attach: (next) => {
      if (next === source) return;
      disconnect();
      source = next;
      connect();
      notify();
    },
  };
}

export function createEnginePort(): EnginePort {
  const transport = memoryStore(IDLE_TRANSPORT);
  const readAlong = memoryStore(IDLE_READ_ALONG);
  const preparation = memoryStore<SpeechPreparation | null>(null);
  const clock = relay(IDLE_CLOCK);

  let current: PlaybackCommands | undefined;
  const engine = (): PlaybackCommands => {
    if (!current) throw new Error("Playback command before the engine mounted");
    return current;
  };

  return {
    transport,
    readAlong,
    preparation,
    clock,
    // Stable functions over the engine's latest ones, called in the same stack.
    commands: {
      chooseVoice: (voice, refresh) => engine().chooseVoice(voice, refresh),
      replaySentence: () => engine().replaySentence(),
      playChapter: (np, queue, autoplay) => engine().playChapter(np, queue, autoplay),
      togglePlay: () => engine().togglePlay(),
      seek: (sec) => engine().seek(sec),
      skip: (delta) => engine().skip(delta),
      seekToSentence: (idx) => engine().seekToSentence(idx),
      goToChapter: (qi) => engine().goToChapter(qi),
      setSleepTimer: (minutes) => engine().setSleepTimer(minutes),
      setRate: (rate) => engine().setRate(rate),
      nextChapter: () => engine().nextChapter(),
      prevChapter: () => engine().prevChapter(),
      stop: () => engine().stop(),
    },
    publish: (next) => {
      current = next.player;
      clock.attach(next.clock);
      transport.set(next.player);
      readAlong.set(next.readAlong);
      preparation.set(next.preparation);
    },
    detach: () => {
      current = undefined;
      clock.attach();
      transport.set(IDLE_TRANSPORT);
      readAlong.set(IDLE_READ_ALONG);
      preparation.set(null);
    },
  };
}

/** The app's engine: published by the bridge, served by `PlaybackLive`. */
export const enginePort = createEnginePort();
