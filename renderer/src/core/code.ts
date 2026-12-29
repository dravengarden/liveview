import type { CodeLanguage } from "./language.ts";
import type { Listing } from "./model.domain.ts";
import type { Report } from "./problem.domain.ts";

export interface ListingStyle {
  readonly label: string;
  /** One palette index per UTF-16 unit. Zero inherits the surrounding text colour. */
  readonly ink?: Uint8Array;
}

const allowed = new Set(["MIT", "BSD-2-Clause", "BSD-3-Clause", "MPL-2.0", "Apache-2.0", "ISC", "TextMate"]);

export async function prepareCode(
  listings: readonly Listing[], languages: readonly CodeLanguage[], report: Report,
): Promise<ReadonlyMap<Listing, ListingStyle>> {
  const registry = new Map<string, CodeLanguage>();
  for (const language of languages) {
    if (!allowed.has(language.licence)) throw new Error(`Unsupported grammar licence for ${language.name}`);
    for (const key of [language.name, ...language.aliases]) registry.set(key.toLowerCase(), language);
  }
  const styles = new Map<Listing, ListingStyle>();
  for (const listing of listings) {
    const { language, text, line, column } = listing;
    const found = registry.get(language.toLowerCase());
    if (!found) {
      if (language) report("unknown-language", { line, column }, `Unregistered code language: ${language}`);
      styles.set(listing, { label: language });
      continue;
    }
    const { colour } = await import("./highlight.ts");
    const ink = new Uint8Array(text.length);
    await colour(found, text, ink);
    for (const { start, end, language: inner } of found.nested?.(text) ?? []) {
      const nested = registry.get(inner);
      if (nested) await colour(nested, text.slice(start, end), ink.subarray(start, end));
    }
    styles.set(listing, { label: found.label, ink });
  }
  return styles;
}
