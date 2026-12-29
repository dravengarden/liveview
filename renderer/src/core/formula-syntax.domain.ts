import { isCjk } from "./cjk.domain.ts";

/** What a formula can end with. Not a dash or a slash, as in `$10–$20` and `$A/$B`, but `\%`. */
const ENDS = /(?:[\p{L}\p{N})\]}'|!*+]|\\[^\p{L}])$/u;

/**
 * Where the first formula in a block starts, or null. Prices and shell variables
 * are not formulas: an opening `$` touches what follows, a closing one touches
 * what is before it and no digit follows it.
 */
export function findFormula(text: string): number | null {
  const signs = [...text.matchAll(/(?<!\\)(?:\\\\)*(\$+)/g)].map((match) => ({
    at: match.index + match[0].length - (match[1]?.length ?? 0),
    length: match[1]?.length ?? 0,
  }));
  for (const [index, { at, length }] of signs.entries()) {
    if (length > 2) continue;
    if (length === 2) {
      if (text.slice(0, at).trim() === "" || signs.slice(index + 1).some((sign) => sign.length === 2)) return at;
      continue;
    }
    const close = signs[index + 1];
    if (close?.length !== 1) continue;
    const content = text.slice(at + 1, close.at);
    const last = content.at(-1) ?? "";
    if (/^\s/.test(content) || !ENDS.test(content) || isCjk(last)) continue;
    if (!/^\p{N}/u.test(text.slice(close.at + 1))) return at;
  }
  return null;
}
