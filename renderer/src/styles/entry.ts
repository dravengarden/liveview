import { layers } from "../catalog/styles.gen.ts";

/**
 * Ordered package imports for a rendered fragment. Use at build time, before
 * adding host markup. Variants, host CSS and formula styles remain opt-in.
 */
export function stylesFor(html: string, layer: "none" | "base" | "theme" = "theme"): string[] {
  if (layer === "none") return [];
  const used = new Set<string>();
  let parts = false;
  // Static components have no versioned client hooks. Inspect only tags,
  // never examples of markup in a code block.
  for (const [tag] of html.matchAll(/<[a-z][^>]*>/gi)) {
    if (!tag.includes(" data-")) continue;
    const name = / data-component="?([\w-]+)@/.exec(tag)?.[1];
    if (name) used.add(name);
    if (tag.includes(" data-tone=")) used.add("callout");
    if (/ data-steps[ =>]/.test(tag)) used.add("steps");
    if (/ data-(?:header|disclosure|icon|slot)[ =>]/.test(tag)) parts = true;
  }
  if (used.has("walkthrough")) used.add("steps");
  const entries = (kind: keyof typeof layers): string[] => layers[kind]
    .filter(name => used.has(name))
    .map(name => `liveview-renderer/${kind}/${name}.css`);
  const paths = ["liveview-renderer/base/core.css", ...entries("base")];
  if (layer === "theme") {
    paths.push("liveview-renderer/theme/core.css", "liveview-renderer/fonts/inter.css");
    if (parts) paths.push("liveview-renderer/theme/parts.css");
    paths.push(...entries("theme"));
  }
  return paths;
}
