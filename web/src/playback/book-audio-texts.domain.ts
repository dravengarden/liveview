import type { BookAudioState } from "@/audio/book-audio.domain.ts";
import type { Translate } from "@/i18n/i18n.domain.ts";

interface Texts {
  readonly text: string;
  readonly failed: boolean;
  /** What a tap asks for. */
  readonly actions: readonly { readonly label: string; readonly on: boolean }[];
}

/** The state of a book's audio in words, with what can be done about it. */
export function bookAudioTexts(state: BookAudioState, t: Translate): Texts {
  const stop = { label: t("bookAudio.stop"), on: false };
  switch (state.kind) {
    case "off":
      return {
        text: state.done > 0
          ? t("bookAudio.some", { done: state.done, total: state.total })
          : t("bookAudio.none", { total: state.total }),
        failed: false,
        actions: [{ label: t("bookAudio.make"), on: true }],
      };
    case "requested":
      return { text: t("bookAudio.requested"), failed: false, actions: [stop] };
    case "making":
      return {
        text: t("bookAudio.making", { done: state.done, total: state.total }),
        failed: false,
        actions: [stop],
      };
    case "failed":
      return {
        text: t("bookAudio.failed", { n: state.failed }),
        failed: true,
        actions: [{ label: t("bookAudio.tryAgain"), on: true }, stop],
      };
    case "made":
      return {
        text: t("bookAudio.some", { done: state.done, total: state.total }),
        failed: false,
        actions: [stop],
      };
  }
}
