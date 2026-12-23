// Chapter media identities: the content hashes and sizes that address a
// chapter's audio and marks, and how a DAG resource maps onto them.

export interface ChapterMedia {
  /** Audio content hash — the offline cache key the native player shares. */
  audioHash?: string;
  /** Exact cached audio body length, used by native to reject partial files. */
  audioBytes?: number;
  /** Marks (word/sentence timing) blob hash — fetch `/api/blob/<hash>` (cached). */
  marksHash?: string;
}

export interface DagMediaResource {
  hash: string;
  kind: string;
  path: string;
  bytes?: number;
}

export interface ParsedMediaResource {
  key: string;
  kind: "audio" | "marks";
  hash: string;
  bytes?: number;
}

/** Parse one DAG audio/marks resource without touching storage. */
export function parseMediaResource(
  resource: DagMediaResource,
): ParsedMediaResource | undefined {
  if (resource.kind !== "audio" && resource.kind !== "marks") return undefined;
  const hashIdx = resource.path.lastIndexOf("#");
  // Voice variants must not replace the canonical chapter's media hashes.
  if (hashIdx >= 0 && resource.path.slice(hashIdx).includes("@")) return undefined;
  const body = hashIdx >= 0 ? resource.path.slice(0, hashIdx) : resource.path;
  const parts = body.split("/");
  if (parts.length < 4) return undefined;
  const slug = parts[0] ?? "";
  const lang = parts[2] ?? "";
  const rel = parts.slice(3).join("/");
  if (!slug || !lang || !rel) return undefined;
  const parsed: ParsedMediaResource = {
    key: keyOf(slug, lang, rel),
    kind: resource.kind,
    hash: resource.hash,
  };
  const bytes = resource.bytes;
  if (
    resource.kind === "audio" && typeof bytes === "number" &&
    Number.isFinite(bytes) && bytes > 0
  ) {
    parsed.bytes = Math.floor(bytes);
  }
  return parsed;
}

export function keyOf(slug: string, lang: string, rel: string): string {
  return `${slug}|${lang}|${rel}`;
}
