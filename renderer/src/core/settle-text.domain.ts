import { isCjk } from "./cjk.domain.ts";
import type { Inline } from "./model.domain.ts";

/** Stands for a unit whose text stays as typed: code, an image or a bare address. */
const OPAQUE = "\uFFFC";
/** Stands for a line break the author asked for; it matches `\s`. */
const BREAK = "\u2028";

const OPENS = /^[\s([{（［｛【《〈「『“‘—–]$/u;
const CLOSES = /^[\s)\]}）］｝】》〉」』”’,.;:!?，。、；：！？…]$/u;
const WORD = /^[\p{L}\p{N}\uFFFC]$/u;
const DIGIT = /^\p{N}$/u;

/**
 * Text as it will be shown. A line break in the source disappears between two
 * characters of a script without spaces and is a space elsewhere; straight
 * quotes become curly. Both look through emphasis and links. Dashes stay as typed.
 */
export function settleText(content: readonly Inline[]): readonly Inline[] {
  const shown = settle(flatten(content));
  // Most text has nothing to settle and stays the same object.
  if (shown.size === 0) return content;
  const changes = shown.entries();
  let change = changes.next().value;
  let at = 0;
  const rebuild = (inlines: readonly Inline[]): readonly Inline[] =>
    inlines.map((inline): Inline => {
      switch (inline.kind) {
        case "text": {
          const from = at;
          at += inline.text.length;
          let text = "";
          let done = from;
          while (change !== undefined && change[0] < at) {
            text += inline.text.slice(done - from, change[0] - from) + change[1];
            done = change[0] + 1;
            change = changes.next().value;
          }
          return done === from ? inline : { kind: "text", text: text + inline.text.slice(done - from) };
        }
        case "value":
        case "raw":
        case "math":
        case "code":
        case "image":
        case "break":
          at += 1;
          return inline;
        case "link":
          if (inline.bare) {
            at += 1;
            return inline;
          }
          return { ...inline, children: rebuild(inline.children) };
        case "strong":
        case "emphasis":
        case "strike":
        case "element":
          return { ...inline, children: rebuild(inline.children) };
      }
    });
  return rebuild(content);
}

/** The whole run as one string, so that a rule can look past the end of a unit. */
function flatten(content: readonly Inline[]): string {
  return content.map((inline): string => {
    switch (inline.kind) {
      case "text":
        return inline.text;
      case "value":
      case "raw":
      case "math":
      case "code":
      case "image":
        return OPAQUE;
      case "break":
        return BREAK;
      case "link":
        return inline.bare ? OPAQUE : flatten(inline.children);
      case "strong":
      case "emphasis":
      case "strike":
      case "element":
        return flatten(inline.children);
    }
  }).join("");
}

const CANDIDATE = /[\n"']/g;

/** What to show instead of a UTF-16 unit of `flat`, by its index, in order. */
function settle(flat: string): ReadonlyMap<number, string> {
  const shown = new Map<number, string>();
  let double = false;
  let single = false;
  for (const { index: i, 0: unit } of flat.matchAll(CANDIDATE)) {
    // A quote before this one is already curly, and so tells which way it faces.
    const before = shown.get(i - 1) ?? characterBefore(flat, i);
    const after = characterAt(flat, i + 1);
    if (unit === "\n") {
      shown.set(i, isCjk(before) && isCjk(after) ? "" : " ");
      continue;
    }
    const opens = before === "" || OPENS.test(before);
    const closes = after === "" || CLOSES.test(after);
    if (unit === '"') {
      // Inches, as in 6" of rain, unless a quotation is open.
      if (!double && closes && DIGIT.test(before)) continue;
      double = opens === closes ? !double : opens;
      shown.set(i, double ? "“" : "”");
      continue;
    }
    const inWord = WORD.test(before) && WORD.test(after) && !isCjk(before) && !isCjk(after);
    if (inWord || (opens && !closes && !quotationFollows(flat.slice(i + 1)))) {
      shown.set(i, "’");
      continue;
    }
    single = opens === closes ? !single : opens;
    shown.set(i, single ? "‘" : "’");
  }
  return shown;
}

/** Whether `'` opens a quotation rather than shortening a word, as in ’90s or ’tis. */
function quotationFollows(rest: string): boolean {
  return !DIGIT.test(rest[0] ?? "") && /'(?![\p{Script=Latin}\p{N}])/u.test(rest);
}

/** The character that starts at `index`, or nothing at the end. */
function characterAt(text: string, index: number): string {
  const point = text.codePointAt(index);
  return point === undefined ? "" : String.fromCodePoint(point);
}

/** The character that ends before `index`, which may take two units. */
function characterBefore(text: string, index: number): string {
  const last = text[index - 1] ?? "";
  return /^[\uDC00-\uDFFF]$/.test(last) ? `${text[index - 2] ?? ""}${last}` : last;
}
