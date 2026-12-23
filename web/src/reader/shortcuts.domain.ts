// Desktop keyboard shortcuts for playback + a `?` cheat-sheet. One binding per
// action (QQ Music / YouTube style — no aliases). `shortcuts` is the list the
// cheat-sheet renders; `shortcutAction` decides what a key press does.

import { RATES } from "@/audio/playback.domain";

export type ShortcutGroup = "playback" | "chapter" | "speed" | "general";

export type ShortcutId =
  | "playPause"
  | "back"
  | "forward"
  | "prevChapter"
  | "nextChapter"
  | "slower"
  | "faster"
  | "help";

export interface ShortcutDef {
  readonly id: ShortcutId;
  /** Display chips, already platform-resolved (e.g. ["⌘", "←"]). */
  readonly keys: readonly string[];
}

/** The cheat-sheet, in display order. macOS uses ⌘; everything else uses Ctrl as
 *  the primary modifier (QQ Music's Cmd+←/→ for prev/next, adapted
 *  cross-platform). */
export function shortcuts(
  apple: boolean,
): readonly { readonly group: ShortcutGroup; readonly shortcuts: readonly ShortcutDef[] }[] {
  const primary = apple ? "⌘" : "Ctrl";
  return [
    {
      group: "playback",
      shortcuts: [
        { id: "playPause", keys: ["Space"] },
        { id: "back", keys: ["←"] },
        { id: "forward", keys: ["→"] },
      ],
    },
    {
      group: "chapter",
      shortcuts: [
        { id: "prevChapter", keys: [primary, "←"] },
        { id: "nextChapter", keys: [primary, "→"] },
      ],
    },
    {
      group: "speed",
      shortcuts: [{ id: "slower", keys: ["<"] }, { id: "faster", keys: [">"] }],
    },
    { group: "general", shortcuts: [{ id: "help", keys: ["?"] }] },
  ];
}

/** The parts of a keydown event a shortcut can depend on. */
export interface KeyPress {
  readonly key: string;
  readonly code: string;
  readonly metaKey: boolean;
  readonly ctrlKey: boolean;
  readonly altKey: boolean;
  readonly shiftKey: boolean;
}

/** What a press asks for; `closeHelp` leaves the key to the browser as well. */
export function shortcutAction(
  press: KeyPress,
  { apple, playback }: {
    readonly apple: boolean;
    /** Playback is the active activity: audio is playing (or buffering toward
     *  it), or the playing chapter's read-along page is shown. A merely
     *  restored, paused session is a resume hint — plain reading must keep
     *  Space / arrows for scrolling and ⌘/Ctrl+arrows for browser navigation. */
    readonly playback: boolean;
  },
): ShortcutId | "closeHelp" | null {
  const primary = apple ? press.metaKey : press.ctrlKey;
  const secondary = apple ? press.ctrlKey : press.metaKey;
  // The cheat-sheet opens anytime, no audio needed.
  if (press.key === "?" && !primary && !secondary && !press.altKey) return "help";
  if (press.key === "Escape") return "closeHelp";
  if (!playback || secondary || press.altKey) return null;
  // Overrides browser back/forward (works in the native shell + most browsers).
  if (primary) {
    if (press.shiftKey) return null;
    if (press.key === "ArrowLeft") return "prevChapter";
    return press.key === "ArrowRight" ? "nextChapter" : null;
  }
  // The char already carries Shift.
  if (press.key === "<") return "slower";
  if (press.key === ">") return "faster";
  if (press.shiftKey) return null;
  if (press.code === "Space") return "playPause";
  if (press.key === "ArrowLeft") return "back";
  return press.key === "ArrowRight" ? "forward" : null;
}

/** Seconds that ← and → skip. */
export const SEEK_STEP_S = 15;

/** The next playback rate in a direction, staying within the offered ones. */
export function steppedRate(rate: number, direction: 1 | -1): number {
  const at = RATES.indexOf(rate);
  const next = (at < 0 ? RATES.indexOf(1) : at) + direction;
  return RATES[Math.min(RATES.length - 1, Math.max(0, next))] ?? rate;
}
