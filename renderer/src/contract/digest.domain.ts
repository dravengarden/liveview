import type { BlockKind, Formula } from "./blocks.domain.ts";

/**
 * cyrb53 over UTF-16 units, as 11 characters in base 36. It tells an edited block
 * from an unedited one, and has to be synchronous in a browser; it is not a
 * security measure.
 */
export function textDigest(text: string): string {
  let a = 0xdeadbeef;
  let b = 0x41c6ce57;
  for (let i = 0; i < text.length; i++) {
    const unit = text.charCodeAt(i);
    a = Math.imul(a ^ unit, 2654435761);
    b = Math.imul(b ^ unit, 1597334677);
  }
  a = Math.imul(a ^ (a >>> 16), 2246822507) ^ Math.imul(b ^ (b >>> 13), 3266489909);
  b = Math.imul(b ^ (b >>> 16), 2246822507) ^ Math.imul(a ^ (a >>> 13), 3266489909);
  return (4294967296 * (2097151 & b) + (a >>> 0)).toString(36).padStart(11, "0");
}

/**
 * The hash of a block: its kind, a newline and its text. Each formula follows as
 * U+0000, its position, a colon and its TeX. Markdown cannot contain U+0000, so a
 * block without formulas never shares its input with one that has some.
 */
export function blockDigest(
  kind: BlockKind,
  text: string,
  formulas: readonly Formula[] = [],
): string {
  return textDigest(
    `${kind}\n${text}${formulas.map(({ at, tex }) => `\u0000${at}:${tex}`).join("")}`,
  );
}

/** Ids in reading order: the hash, then `hash.2`, `hash.3` for repeated content. */
export function blockIds(hashes: readonly string[]): readonly string[] {
  const seen = new Map<string, number>();
  return hashes.map((hash) => {
    const nth = (seen.get(hash) ?? 0) + 1;
    seen.set(hash, nth);
    return nth === 1 ? hash : `${hash}.${nth}`;
  });
}
