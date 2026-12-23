/** Stable hue (0-359) from a slug, so a coverless book still reads as itself
 *  everywhere. */
export function coverHue(slug: string): number {
  let h = 0;
  for (let i = 0; i < slug.length; i++) h = (h * 31 + slug.charCodeAt(i)) | 0;
  return Math.abs(h) % 360;
}
