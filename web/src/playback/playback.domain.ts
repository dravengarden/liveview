// The playback contract: what surfaces show and what they can ask for. The
// engine (audio/player.tsx) implements it; the Playback service carries it.

import type { NowPlaying, Track } from "@/audio/playback.domain.ts";
import type { VoiceChoice } from "@/audio/voice-model.domain.ts";

/** What every transport surface shows: the loaded chapter, its queue, and the
 *  slow-changing playback state. Never the clock, the spoken sentence or the
 *  preparation stage; those change on their own and have their own snapshots. */
export interface PlaybackTransport {
  voices: VoiceChoice[];
  voiceBusy: boolean;
  voiceError: string | null;
  nowPlaying: NowPlaying | null;
  playing: boolean;
  /** Native AVPlayer has play intent but is waiting for data/decoder readiness. */
  buffering: boolean;
  /** True while fetching sentences + synthesizing audio (first play is slow). */
  loading: boolean;
  error: string | null;
  rate: number;
  canPrev: boolean;
  canNext: boolean;
  /** The playing book's ordered chapter queue (with labels). */
  queue: Track[];
  queueIndex: number;
  /** Sleep timer: the chosen option in minutes (0 = off). Drives the menu's
   *  selected highlight; the visible chip uses `sleepRemainingMin` instead. */
  sleepMinutes: number;
  /** Sleep timer: whole minutes remaining (ceil), counting down only while
   *  playing (frozen on pause), WeChat-Reading style. 0 = off. */
  sleepRemainingMin: number;
  /** Set when a fresh page load reconciled the resume point to a newer position
   *  from ANOTHER device — drives the "已同步…" snackbar. `seq` lets an identical
   *  message re-fire the toast; null until/unless a cross-device sync lands. */
  syncNotice: { message: string; seq: number } | null;
}

/** What a surface can ask of the engine. Every command is a plain synchronous
 *  function: iOS only lets `play()` start inside the task of the tap. */
export interface PlaybackCommands {
  chooseVoice: (voice: string, refresh?: boolean) => void;
  replaySentence: () => void;
  /** Start (or replace) playback at a chapter, seeding the book's chapter queue.
   *  `autoplay` (default false = audiobook "open paused, tap to start") is true
   *  for the reader's read-aloud button, which should begin speaking on one tap. */
  playChapter: (
    np: Omit<NowPlaying, "chapterLabel">,
    queue: Track[],
    autoplay?: boolean,
  ) => void;
  togglePlay: () => void;
  seek: (sec: number) => void;
  /** Jump by a delta (negative = back) in seconds, clamped to the chapter. */
  skip: (deltaSec: number) => void;
  seekToSentence: (idx: number) => void;
  /** Jump to a chapter by queue index and play it. */
  goToChapter: (qi: number) => void;
  /** Arm/replace/cancel the sleep timer (0 cancels). */
  setSleepTimer: (minutes: number) => void;
  setRate: (r: number) => void;
  nextChapter: () => void;
  prevChapter: () => void;
  stop: () => void;
}
