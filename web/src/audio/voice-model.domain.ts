import type { NowPlaying } from "./playback.domain";

export function voicePreferenceKey(np: NowPlaying): string {
  return `audio.voice:${JSON.stringify([np.bookSlug, np.rendition, np.lang])}`;
}

export interface VoiceChoice {
  id: string;
  label: string;
  status: "available" | "queued" | "running" | "ready" | "failed";
  audio_hash: string | null;
  marks_hash: string | null;
  bytes: number | null;
  seconds?: number;
}

export interface SpeechPreparation {
  phase: "checking" | "queued" | "generating" | "reconnecting" | "loading" | "failed";
  voice: string;
  label: string;
  /** Time this device started waiting, not an estimate of server work. */
  startedAt: number;
}

export interface ChapterVoices {
  readonly recording?: VoiceChoice;
  id: string;
  default_voice: string;
  voices: VoiceChoice[];
  effective?: SpeechOptions & { sources: Record<string, string> };
  encoding?: { bitrate_kbps: number; speed_percent: number };
  /** How far the audio is of a chapter that names no voices. */
  status?: VoiceChoice["status"];
  /** Nothing in this chapter is spoken, so it never gets audio. */
  silent?: boolean;
}

export interface SpeechOptions {
  generation?: "all" | "on_demand";
  voices?: string[];
  default_voice?: string;
  bitrate_kbps?: number;
  speed_percent?: number;
  pronunciations?: Record<string, string>;
  omit_speakers?: string[];
}

export interface SpeechConfig extends SpeechOptions {
  languages?: Record<string, string | SpeechOptions>;
  chapters?: Record<string, string | SpeechOptions>;
}

export interface SpeechCatalog {
  /** Whether the server makes audio for this book; missing on older servers. */
  audio_on?: boolean;
  /** False on a server that cannot make audio at all. */
  speech_engine?: false;
  chapters: ChapterVoices[];
  policies: Record<string, { global: SpeechConfig; book: SpeechConfig; rendition: SpeechConfig }>;
  installed_voices: string[];
  bitrates_kbps: number[];
}

export function selectPreferredVoice(chapter: ChapterVoices, preference: string | null, explicit?: string): VoiceChoice | undefined {
  const articleDefault = chapter.effective?.sources["default_voice"]?.includes("chapter") ? chapter.default_voice : undefined;
  const id = explicit ?? articleDefault ?? preference ?? chapter.default_voice;
  const choice = chapter.voices.find(v => v.id === id);
  // A saved preference from another chapter must not start synthesis
  // when a published recording is already available.
  if (chapter.recording && (id === chapter.default_voice || choice?.status !== "ready")) {
    return chapter.recording;
  }
  return choice ?? chapter.voices.find(v => v.id === chapter.default_voice);
}
