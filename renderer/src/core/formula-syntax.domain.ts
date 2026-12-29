import { isCjk } from "./cjk.domain.ts";

/** Ordinary endings exclude the dash and slash in `$10–$20` and `$A/$B`, but allow `\%`. */
const ENDS = /(?:[\p{L}\p{N})\]}'|!*+]|\\[^\p{L}])$/u;

/** Pair neighbouring unescaped signs once. A failed opener can still be a closer,
 * and a failed closer can start the next formula. Never scan past another sign. */
export function formulaEnds(source: string): ReadonlyMap<number, number> {
  const ends = new Map<number, number>();
  let start = -1;
  let width = 0;
  for (const match of source.matchAll(/(?<!\\)(?:\\\\)*(\$+)/g)) {
    const size = match[1]!.length;
    const end = match.index + match[0].length;
    const at = end - size;
    if (size === width && size <= 2) {
      const tex = source.slice(start + width, at);
      if (size === 2 ? tex.trim() !== "" : inline(tex, source.slice(end, end + 2))) {
        ends.set(start, end);
      }
    }
    start = at;
    width = size;
  }
  return ends;
}

function inline(tex: string, after: string): boolean {
  // In **$A** and **$B** the stars belong to the surrounding emphasis.
  if (/^\s/.test(tex) || tex.includes("](") || tex.endsWith("**") || /^\p{N}/u.test(after)) return false;
  // A TeX command disambiguates an expression ending in an operator or space,
  // as in a calculation followed by its result in bold. Plain `$x $` stays text.
  if (/\\[a-zA-Z]+/.test(tex) && /[= \t]$/.test(tex) && !/[\n`]/.test(tex)) return true;
  // A trailing operator in TeX can also separate two prices or shell variables.
  if (/[=,>?.-]$/.test(tex) && !/^[a-zA-Z_]/.test(after)) return true;
  if (/[\p{M}°]$|\p{N}[万亿]$/u.test(tex)) return true;
  return ENDS.test(tex) && !isCjk(tex.at(-1) ?? "");
}
