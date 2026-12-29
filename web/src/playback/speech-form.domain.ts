// The audio settings form: which policy a scope edits, how an override becomes
// text fields and back, and the choices each field offers.

import type { NowPlaying } from "@/audio/playback.domain";
import type {
  ChapterVoices,
  SpeechCatalog,
  SpeechConfig,
  SpeechOptions,
} from "@/audio/voice-model.domain";

export const SPEECH_SCOPES = ["chapter", "rendition", "book", "global"] as const;
export type SpeechScope = (typeof SPEECH_SCOPES)[number];

/** The chapter whose policies are edited. */
export type SpeechTarget = Pick<NowPlaying, "bookSlug" | "chapterPath" | "rendition" | "lang">;

export interface SpeechForm {
  readonly options: SpeechConfig;
  /** Pronunciation rules as typed, one `word = pronunciation` per line. */
  readonly words: string;
  /** Speaker names as typed, separated by commas. */
  readonly speakers: string;
}

/** Why the form could not be loaded or saved. */
export type SpeechProblem =
  | { readonly kind: "unavailable" }
  | { readonly kind: "invalid-pronunciation" }
  | { readonly kind: "request"; readonly message: string };

export const EMPTY_FORM: SpeechForm = { options: {}, words: "", speakers: "" };

const articleOf = ({ bookSlug, chapterPath, lang }: SpeechTarget): string =>
  `${lang}/${chapterPath.replace(`${bookSlug}/`, "")}`;

export function speechChapter(
  catalog: SpeechCatalog | null,
  target: SpeechTarget,
): ChapterVoices | undefined {
  const id = `${target.rendition}/${articleOf(target)}`;
  return catalog?.chapters.find((chapter) => chapter.id === id);
}

/** The overrides stored at one scope. A bare string is a default voice. */
export function speechForm(
  catalog: SpeechCatalog,
  target: SpeechTarget,
  scope: SpeechScope,
): SpeechForm {
  const policy = catalog.policies[target.rendition]!;
  const raw = scope === "chapter"
    ? policy.rendition.chapters?.[articleOf(target)]
    : policy[scope];
  const { generation, ...rest }: SpeechConfig = typeof raw === "string" ? { default_voice: raw } : raw ?? {};
  // A server with a switch for each book tells it here to older readers as well,
  // and would take it back from them.
  const options = catalog.audio_on === undefined && generation ? { ...rest, generation } : rest;
  return {
    options,
    words: Object.entries(options.pronunciations ?? {}).map(([a, b]) => `${a} = ${b}`).join("\n"),
    speakers: (options.omit_speakers ?? []).join(", "),
  };
}

/** Override one option, or inherit it again with `undefined`. A default voice
 *  outside the available list joins it. */
export function withOption<K extends keyof SpeechOptions>(
  form: SpeechForm,
  key: K,
  value: SpeechOptions[K] | undefined,
): SpeechForm {
  const options: SpeechConfig = { ...form.options };
  if (value === undefined) delete options[key];
  else Object.assign(options, { [key]: value });
  if (
    key === "default_voice" && typeof value === "string" &&
    options.voices && !options.voices.includes(value)
  ) options.voices = [...options.voices, value];
  return { ...form, options };
}

/** The options to store, or null when a pronunciation line is not a rule. */
export function encodeSpeechForm({ options, words, speakers }: SpeechForm): SpeechConfig | null {
  const next = { ...options };
  if (next.pronunciations) {
    const rules: Record<string, string> = {};
    for (const line of words.split("\n").filter((s) => s.trim())) {
      const at = line.indexOf("=");
      if (at < 1 || !line.slice(at + 1).trim()) return null;
      rules[line.slice(0, at).trim()] = line.slice(at + 1).trim();
    }
    next.pronunciations = rules;
  }
  if (next.omit_speakers) {
    next.omit_speakers = speakers.split(/[,，\n]/).map((s) => s.trim()).filter(Boolean);
  }
  return next;
}

/** Where a scope is stored, and the body that replaces it. */
export function speechPolicyRequest(
  target: SpeechTarget,
  scope: SpeechScope,
  speech: SpeechConfig,
): { readonly path: string; readonly body: unknown } {
  if (scope === "global") return { path: "/api/speech-defaults", body: speech };
  return {
    path: `/api/speech/${encodeURIComponent(target.bookSlug)}`,
    body: {
      speech,
      ...(scope === "book" ? {} : { rendition: target.rendition }),
      ...(scope === "chapter" ? { chapter: articleOf(target) } : {}),
    },
  };
}

export function voiceName(id: string): string {
  if (id === "kokoro:af_heart") return "Heart · Kokoro";
  if (id === "kokoro:af_bella") return "Bella · Kokoro";
  return id.replace(/^edge:/, "").replace(/Neural$/, "");
}

/** Every voice the form can name: installed, generated, or already chosen. */
export function selectableVoices(
  catalog: SpeechCatalog | null,
  chapter: ChapterVoices | undefined,
  options: SpeechConfig,
): string[] {
  return [
    ...new Set([
      ...(catalog?.installed_voices ?? []),
      ...(chapter?.voices.map((voice) => voice.id) ?? []),
      ...(options.voices ?? []),
      ...(options.default_voice ? [options.default_voice] : []),
    ]),
  ];
}

export const bitrateChoices = (catalog: SpeechCatalog | null): number[] =>
  catalog?.bitrates_kbps ?? [32, 48, 64, 96, 128, 160];

export function speedChoices(options: SpeechConfig): number[] {
  const own = options.speed_percent ? [options.speed_percent] : [];
  return [...new Set([50, 75, 90, 100, 110, 125, 150, ...own])].sort((a, b) => a - b);
}

/** The text key naming the scope a chapter's effective option comes from. */
export function optionSourceKey(chapter: ChapterVoices | undefined, option: string): string {
  const source = chapter?.effective?.sources[option];
  return source?.includes("chapter")
    ? "speech.chapter"
    : `speech.${source?.split(":")[0] ?? "builtin"}`;
}
