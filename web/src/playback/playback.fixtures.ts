import { mergeFixtures, valueFixture } from "@construct/core";
import { type Context, Effect, Stream } from "effect";
import { memoryStore } from "@/_store/store.domain.ts";
import type { BookAudio } from "@/audio/book-audio.domain.ts";
import type { AudioReadAlong, AudioTime, NowPlaying, Track } from "@/audio/playback.domain.ts";
import type {
  SpeechCatalog,
  SpeechPreparation,
  VoiceChoice,
} from "@/audio/voice-model.domain.ts";
import type { NetworkClass } from "@/sync/downloads.domain.ts";
import { Reachability } from "@/sync/sync.service.ts";
import type { PlaybackCommands, PlaybackTransport } from "./playback.domain.ts";
import {
  Artwork,
  BookNarration,
  OfflineAudio,
  Playback,
  SpeechPolicies,
  SpeechPoliciesUnavailable,
  SpeechRequestFailed,
  WaitingClock,
} from "./playback.service.ts";

const NOON = Date.UTC(2026, 0, 1, 12);

const voice = (id: string, label: string, status: VoiceChoice["status"] = "ready"): VoiceChoice => ({
  id, label, status, audio_hash: null, marks_hash: null, bytes: 4_000_000, seconds: 1260,
});
const VOICES = [
  voice("kokoro:af_heart", "Heart · Kokoro"),
  voice("kokoro:af_bella", "Bella · Kokoro", "available"),
];
const chapters = (count: number, label = (n: number) => `Chapter ${n}`): Track[] =>
  Array.from({ length: count }, (_, i) => ({ path: `tide/${i + 1}.md`, label: label(i + 1) }));

const CHAPTER: NowPlaying = {
  bookSlug: "tide",
  bookLabel: "The Tide Tables",
  cover: true,
  chapterPath: "tide/2.md",
  chapterLabel: "Chapter 2",
  lang: "en",
  rendition: "audio",
  voice: "kokoro:af_heart",
};
const SENTENCES = [
  "The harbour kept two clocks, and neither agreed with the sea.",
  "Mara read the first one every morning.",
  "She wrote the difference in a green book, in pencil, because the difference changed.",
  "By noon the boats had already decided which clock to believe.",
  "Nobody asked the sea.",
];

const IDLE: PlaybackTransport = {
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
const PAUSED: PlaybackTransport = {
  ...IDLE,
  voices: VOICES,
  nowPlaying: CHAPTER,
  canPrev: true,
  canNext: true,
  queue: chapters(12),
  queueIndex: 1,
};

/** Accepts every command and does nothing. */
export const INERT: PlaybackCommands = {
  chooseVoice: () => undefined,
  replaySentence: () => undefined,
  playChapter: () => undefined,
  togglePlay: () => undefined,
  seek: () => undefined,
  skip: () => undefined,
  seekToSentence: () => undefined,
  goToChapter: () => undefined,
  setSleepTimer: () => undefined,
  setRate: () => undefined,
  nextChapter: () => undefined,
  prevChapter: () => undefined,
  stop: () => undefined,
};

export interface EngineState {
  readonly transport: PlaybackTransport;
  readonly readAlong: AudioReadAlong;
  readonly preparation: SpeechPreparation | null;
  readonly clock: AudioTime;
}

export const IDLE_STATE: EngineState = {
  transport: IDLE,
  readAlong: { sentences: [], transcriptUnavailable: false, currentIdx: -1 },
  preparation: null,
  clock: { currentTime: 0, duration: 0, currentProgress: 0 },
};
export const PLAYING_STATE: EngineState = {
  transport: { ...PAUSED, playing: true },
  readAlong: { sentences: SENTENCES, transcriptUnavailable: false, currentIdx: 2 },
  preparation: null,
  clock: { currentTime: 312, duration: 1260, currentProgress: 0.45 },
};

/** An engine frozen in one state, and the stores that a test can move. */
export function engine(state: EngineState, commands: Partial<PlaybackCommands> = {}) {
  const stores = {
    transport: memoryStore(state.transport),
    readAlong: memoryStore(state.readAlong),
    preparation: memoryStore(state.preparation),
    clock: memoryStore(state.clock),
  };
  return {
    ...stores,
    fixture: valueFixture(Playback, { ...stores, commands: { ...INERT, ...commands } }),
  };
}

const COVER = `data:image/svg+xml,${
  encodeURIComponent(
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 3 4"><rect width="3" height="4" fill="#2a6f77"/><path d="M0 3q.75-.6 1.5 0t1.5 0v1H0z" fill="#e8d9b0"/></svg>',
  )
}`;
export const Covers = valueFixture(Artwork, {
  coverSrc: () => COVER,
  recoverCover: () => false,
  cardBackdropSrc: () => COVER,
  recoverCardBackdrop: () => false,
});

const Noon = valueFixture(WaitingClock, { now: memoryStore(NOON) });

/** A server without the audio switch: the everyday case has nothing to tell. */
export const narrating = (audio: BookAudio | null) =>
  valueFixture(BookNarration, { audio: () => memoryStore(audio), request: () => Effect.void });

export const Offline = valueFixture(OfflineAudio, {
  available: false,
  cacheStates: memoryStore(new Map()),
  contents: () => Stream.empty,
  voicePreference: () => memoryStore(null),
  retryFailed: Effect.void,
  allowMobileData: () => Effect.void,
  preload: () => Effect.never,
  syncLibrary: Effect.never,
});

export const CATALOG: SpeechCatalog = {
  chapters: [{
    id: "audio/en/2.md",
    default_voice: "kokoro:af_heart",
    voices: VOICES,
    effective: { sources: { bitrate_kbps: "book" } },
    encoding: { bitrate_kbps: 64, speed_percent: 100 },
  }],
  policies: {
    audio: {
      global: { default_voice: "kokoro:af_heart", bitrate_kbps: 96 },
      book: { bitrate_kbps: 64, pronunciations: { Mara: "MAH-ra" } },
      rendition: { chapters: { "en/2.md": { speed_percent: 110, omit_speakers: ["Mara", "Clerk"] } } },
    },
  },
  installed_voices: ["kokoro:af_heart", "kokoro:af_bella", "edge:zh-CN-XiaoxiaoNeural"],
  bitrates_kbps: [48, 64, 96],
};
const Policies = valueFixture(SpeechPolicies, {
  load: () => Effect.succeed(CATALOG),
  save: () => Effect.succeed(CATALOG),
});

const Online = valueFixture(Reachability, {
  offline: memoryStore(false),
  network: memoryStore<NetworkClass>("wifi"),
  downloadedText: memoryStore(null),
});
/** What every playback surface reads besides the engine. */
export const Around = mergeFixtures(mergeFixtures(Covers, Noon), mergeFixtures(Online, narrating(null)));
const Surroundings = mergeFixtures(Around, mergeFixtures(Offline, Policies));
const showing = (state: Partial<EngineState>) =>
  mergeFixtures(engine({ ...PLAYING_STATE, ...state }).fixture, Surroundings);
const transport = (change: Partial<PlaybackTransport>): PlaybackTransport => ({
  ...PLAYING_STATE.transport,
  ...change,
});
const preparing = (
  phase: SpeechPreparation["phase"],
  { id, label }: VoiceChoice = VOICES[1]!,
): SpeechPreparation => ({ phase, voice: id, label, startedAt: NOON - 83_000 });
const NO_TIMELINE: AudioTime = { currentTime: 0, duration: 0, currentProgress: 0 };

/** The everyday case: the second chapter of twelve, a quarter in. */
export const Playing = showing({});
/** The server makes the audio of the book meanwhile. */
export const MakingAudio = mergeFixtures(
  Playing,
  narrating({
    on: true,
    waiting: false,
    editions: { "audio/en": { total: 45, done: 3, working: 42, failed: 0 } },
  }),
);
export const Paused = showing({ transport: PAUSED });
/** Nothing was opened yet. */
export const Nothing = showing(IDLE_STATE);

const LONG = "An exhaustive account of everything the harbour master wrote down between two storms";
/** Long titles, thousands of sentences, forty voices, hours of audio. */
export const Huge = showing({
  transport: transport({
    nowPlaying: { ...CHAPTER, chapterLabel: `${LONG}, part 212`, bookLabel: `${LONG}, second edition` },
    voices: Array.from({ length: 40 }, (_, i) =>
      voice(i ? `edge:voice-${i}Neural` : "kokoro:af_heart", `${LONG}, voice ${i}`)),
    queue: chapters(400, (n) => `${LONG}, part ${n}`),
    queueIndex: 211,
    rate: 3.75,
    sleepMinutes: 90,
    sleepRemainingMin: 89,
  }),
  readAlong: {
    sentences: Array.from({ length: 2000 }, (_, i) => SENTENCES[i % SENTENCES.length]!),
    transcriptUnavailable: false,
    currentIdx: 1,
  },
  clock: { currentTime: 35_940, duration: 36_005, currentProgress: 0.2 },
});

/** Playing stalled, but the chapter's length is known. */
export const Buffering = showing({
  transport: transport({ playing: false, buffering: true, loading: true }),
});
export const Queued = showing({
  transport: { ...PAUSED, voiceBusy: true, loading: true },
  preparation: preparing("queued"),
  clock: NO_TIMELINE,
});
export const Generating = showing({
  transport: transport({ voiceBusy: true }),
  preparation: preparing("generating"),
});
export const Reconnecting = showing({
  transport: { ...PAUSED, voiceBusy: true, loading: true },
  preparation: preparing("reconnecting"),
  clock: NO_TIMELINE,
});
export const SleepArmed = showing({
  transport: transport({ rate: 1.5, sleepMinutes: 30, sleepRemainingMin: 12 }),
});

const TranscriptUnavailable = showing({
  readAlong: { sentences: [], transcriptUnavailable: true, currentIdx: -1 },
});
const SynthesisFailed = showing({
  transport: transport({ voiceError: "Voice generation failed. Please retry." }),
  preparation: preparing("failed"),
});
const MediaFailed = showing({
  transport: { ...PAUSED, error: "The audio could not be decoded." },
  clock: NO_TIMELINE,
});
const withPolicies = (policies: Context.Service.Shape<typeof SpeechPolicies>) =>
  mergeFixtures(
    mergeFixtures(engine(PLAYING_STATE).fixture, Around),
    mergeFixtures(Offline, valueFixture(SpeechPolicies, policies)),
  );
/** The server is too old to have speech policies. */
const PoliciesUnavailable = withPolicies({
  load: () => Effect.fail(new SpeechPoliciesUnavailable()),
  save: () => Effect.succeed(CATALOG),
});
const SaveRefused = withPolicies({
  load: () => Effect.succeed(CATALOG),
  save: () => Effect.fail(new SpeechRequestFailed({ message: "The server refused the change." })),
});

export const alternatives = {
  paused: { layer: Paused },
  nothing: { layer: Nothing },
  huge: { layer: Huge },
  buffering: { layer: Buffering },
  queued: { layer: Queued },
  generating: { layer: Generating },
  reconnecting: { layer: Reconnecting },
  "sleep-armed": { layer: SleepArmed },
};
export const failures = {
  "transcript-unavailable": TranscriptUnavailable,
  "synthesis-failed": SynthesisFailed,
  "media-failed": MediaFailed,
  "policies-unavailable": PoliciesUnavailable,
  "save-refused": SaveRefused,
};
