/**
 * Gives headings the anchors that GitHub gives them, unique within a document:
 * lower case, without punctuation, with a hyphen for each space.
 */
export function createAnchors(): (text: string) => string | null {
  const used = new Set<string>();
  return (text) => {
    const base = text.toLowerCase().replace(/[^\p{L}\p{M}\p{N}\p{Pc} -]/gu, "").replaceAll(" ", "-");
    if (base === "") return null;
    let anchor = base;
    for (let nth = 1; used.has(anchor); nth++) anchor = `${base}-${nth}`;
    used.add(anchor);
    return anchor;
  };
}
