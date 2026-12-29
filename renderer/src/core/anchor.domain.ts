import { isCjk } from "./cjk.domain.ts";

/**
 * Gives headings the anchors that GitHub gives them, unique within a document:
 * lower case, without punctuation, with a hyphen for each space.
 */
export function createAnchors(): (text: string) => string | null {
  const used = new Set<string>();
  /** How far the numbers of a text have come, so that many equal headings stay cheap. */
  const last = new Map<string, number>();
  return (text) => {
    // Join CJK across emphasis and links. Code and HTML keep their boundary markers
    // until this step, so a soft break beside them still counts as a space.
    const joined = text.replace(/(.)\n(?=(.))/gu, (_, before: string, after: string) =>
      isCjk(before) && isCjk(after) ? before : before + " ");
    const base = joined.toLowerCase().replace(/[^\p{L}\p{M}\p{N}\p{Pc} -]/gu, "").replaceAll(" ", "-");
    if (base === "") return null;
    let anchor = base;
    let nth = last.get(base) ?? 0;
    while (used.has(anchor)) {
      nth += 1;
      anchor = `${base}-${nth}`;
    }
    last.set(base, nth);
    used.add(anchor);
    return anchor;
  };
}
