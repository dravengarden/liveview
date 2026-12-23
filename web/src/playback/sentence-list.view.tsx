import { memo } from "react";
import { alpha, type Theme } from "@mui/material/styles";

const Sentence = memo(function Sentence(
  { index, text, active, onSelect }: {
    readonly index: number;
    readonly text: string;
    readonly active: boolean;
    readonly onSelect: (index: number) => void;
  },
): React.JSX.Element {
  return (
    <span data-sent={index} data-active={active ? "" : undefined} onClick={() => onSelect(index)}>
      {text}{" "}
    </span>
  );
});

/** Read-along highlight, in THIS theme's accent (blue / brown / amber / violet
 *  per theme). Three things make it read well on every surface:
 *   • per-theme accent (not a fixed colour) so it never clashes;
 *   • stronger on DARK themes — a low-alpha accent over near-black just
 *     muddies, so dark surfaces get more of the accent;
 *   • non-current sentences DIMMED so the current line pops even before the
 *     band (the Apple-Books focus pattern); and
 *   • a karaoke read-so-far WIPE within the current sentence: a hard edge at the
 *     playhead's within-sentence fraction (`--lv-wipe`, written by
 *     read-along-wipe.ts), the read part stronger than the not-yet part.
 *  Declared once on the column instead of per sentence, so a sentence change
 *  only toggles `data-active` on two spans. */
export function sentenceSx(theme: Theme): Record<string, unknown> {
  const dark = theme.palette.mode === "dark";
  const accent = theme.palette.primary.main;
  const weak = alpha(accent, dark ? 0.16 : 0.1);
  const strong = alpha(accent, dark ? 0.42 : 0.26);
  const wipe =
    `linear-gradient(to right, ${strong} var(--lv-wipe, 0%), ${weak} calc(var(--lv-wipe, 0%) + 1.5%))`;
  return {
    "& [data-sent]": {
      cursor: "pointer",
      borderRadius: `${Number(theme.shape.borderRadius) * 0.5}px`,
      transition: "opacity 0.15s ease",
      background: "transparent",
      opacity: 0.5,
      color: "inherit",
      "&:hover": {
        background: theme.palette.action.hover,
        opacity: 0.78,
      },
    },
    "& [data-sent][data-active]": {
      background: wipe,
      opacity: 1,
      paddingInline: theme.spacing(0.25),
      "&:hover": { background: wipe, opacity: 1 },
    },
  };
}

export interface SentenceListProps {
  readonly sentences: readonly string[];
  /** The spoken sentence, or -1. */
  readonly currentIdx: number;
  /** Keep it stable: a new function re-renders every sentence. */
  readonly onSelect: (index: number) => void;
}

/** The spoken text of a chapter. Style its column with `sentenceSx`. */
export const SentenceList = memo(function SentenceList(
  { sentences, currentIdx, onSelect }: SentenceListProps,
): React.JSX.Element {
  return (
    <>
      {sentences.map((text, index) => (
        // Index key is safe: sentence order is stable for a chapter.
        <Sentence
          key={index}
          index={index}
          text={text}
          active={index === currentIdx}
          onSelect={onSelect}
        />
      ))}
    </>
  );
});
