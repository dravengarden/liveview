import type { SpeechPreparation } from "@/audio/voice-model.domain";
import type { PlaybackTransport } from "./playback.domain.ts";

export type PreparationHint =
  | { readonly kind: "text"; readonly text: string | null }
  | { readonly kind: "key"; readonly key: string };

export interface PreparationStatus {
  readonly phase: SpeechPreparation["phase"];
  readonly failed: boolean;
  readonly hint: PreparationHint;
}

/** What replaces the timeline, or null while the timeline itself is shown.
 *  A known `timeline` stays put through play/seek buffering: the transport
 *  spinner covers that wait, and swapping the panel in would flash on every tap
 *  of Play. */
export function preparationStatus(
  { loading, voiceBusy, error, voiceError }: Pick<
    PlaybackTransport,
    "loading" | "voiceBusy" | "error" | "voiceError"
  >,
  preparation: SpeechPreparation | null,
  { timeline, offline }: { readonly timeline: boolean; readonly offline: boolean },
): PreparationStatus | null {
  const failed = Boolean(error || voiceError);
  if (!preparation && (!loading || timeline) && !voiceBusy && !failed) return null;
  const phase = failed ? "failed" : preparation?.phase ?? "loading";
  const key = (name: string): PreparationHint => ({ kind: "key", key: `audiobook.${name}` });
  const hint: PreparationHint = failed
    // Offline, the raw media error only means "not downloaded"; say so.
    ? offline && error ? key("offlineUnavailable") : { kind: "text", text: error ?? voiceError }
    : phase === "reconnecting" ? key("preparationReconnectHint")
    : phase === "loading" ? key("preparationLoadHint")
    : voiceBusy ? key("voicePreparing") : key("preparationHint");
  return { phase, failed, hint };
}
