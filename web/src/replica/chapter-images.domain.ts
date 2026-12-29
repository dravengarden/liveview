// Which files a chapter needs besides its text: the images it names, as the
// manifest lists them.

import { chapterImage, decodeEntities } from "../reader/article.domain.ts";
import type { PathRecord } from "./schema.domain.ts";

/** `<slug>/<rendition>/<lang>/<file>` as the `<slug>/<file>` that chapters and
 *  their images are known by; a trailing `#asset` goes. */
export function documentPath(path: string): string {
  const [slug, , , ...file] = path.replace(/#asset$/, "").split("/");
  return [slug, ...file].join("/");
}

function contentOf(body: ArrayBuffer): string | undefined {
  try {
    const chapter: unknown = JSON.parse(new TextDecoder().decode(body));
    if (typeof chapter !== "object" || chapter === null || !("content" in chapter)) return undefined;
    return typeof chapter.content === "string" ? chapter.content : undefined;
  } catch {
    // Not a chapter; it names nothing.
    return undefined;
  }
}

/** The document paths of the images in a stored chapter body. */
export function storedImages(path: string, body: ArrayBuffer): readonly string[] {
  const content = contentOf(body);
  if (content === undefined) return [];
  const chapter = documentPath(path);
  const named = new Set<string>();
  for (const [, double, single] of content.matchAll(/<img\b[^>]*?\ssrc\s*=\s*(?:"([^"]*)"|'([^']*)')/gi)) {
    const image = chapterImage(chapter, decodeEntities(double ?? single ?? ""));
    if (image) named.add(image.path);
  }
  return [...named];
}

/** The listed files by document path. */
export type ListedFiles = ReadonlyMap<string, readonly PathRecord[]>;

export function listedFiles(records: ReadonlyMap<string, PathRecord>): ListedFiles {
  const files = new Map<string, PathRecord[]>();
  for (const rec of records.values()) {
    if (rec.kind !== "asset" || rec.unlisted) continue;
    const key = documentPath(rec.path);
    const known = files.get(key);
    if (known) known.push(rec);
    else files.set(key, [rec]);
  }
  return files;
}

/** The listed files that can stand for an image of this chapter: its own
 *  edition's, or else any edition's. */
export function imageRecords(files: ListedFiles, chapter: string, image: string): readonly PathRecord[] {
  const listed = files.get(image) ?? [];
  const [, rendition, lang] = chapter.split("/");
  const [slug, ...file] = image.split("/");
  const own = `${slug}/${rendition}/${lang}/${file.join("/")}#asset`;
  const record = listed.find((rec) => rec.path === own);
  return record ? [record] : listed;
}
