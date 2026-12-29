/**
 * Gives headings the anchors that GitHub gives them, unique within a document:
 * lower case, without punctuation, with a hyphen for each space.
 */
export function createAnchors(): (text: string) => string | null {
  const used = new Set<string>();
  /** How far the numbers of a text have come, so that many equal headings stay cheap. */
  const last = new Map<string, number>();
  return (text) => {
    const base = text.toLowerCase().replace(/[^\p{L}\p{M}\p{N}\p{Pc} -]/gu, "").replaceAll(" ", "-");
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
