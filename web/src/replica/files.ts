// The images and other files of a book, by the path a chapter names them with.
// The server answers for them at an address of its own, which nothing on the
// device can; the stored copy is found through the path the manifest lists.

import { getBlobRecord, noteBlobAccess } from "./blobs.ts";
import { documentPath } from "./chapter-images.domain.ts";
import { rereadStaleIndex } from "./manifest.ts";
import { pathRecord, pathRecords } from "./path-index.ts";
import { replicaUsable } from "./policy.ts";
import { rereadRecord } from "./reread.ts";
import type { PathRecord } from "./schema.domain.ts";

/** Which edition's file is meant when several editions have one. */
export interface Edition {
  readonly lang: string;
  readonly rendition: string;
}

const MIME: Readonly<Record<string, string>> = {
  avif: "image/avif",
  bmp: "image/bmp",
  gif: "image/gif",
  ico: "image/x-icon",
  jpeg: "image/jpeg",
  jpg: "image/jpeg",
  pdf: "application/pdf",
  png: "image/png",
  svg: "image/svg+xml",
  webp: "image/webp",
};

/** A blob does not show an SVG without its type. */
export function fileType(path: string): string {
  const extension = path.slice(path.lastIndexOf(".") + 1).toLowerCase();
  return MIME[extension] ?? "application/octet-stream";
}

let index: { readonly of: ReadonlyMap<string, PathRecord>; readonly files: Map<string, string[]> } | undefined;

/** The listed files under a document path. Built once for each manifest. */
function listed(path: string): readonly string[] {
  const records = pathRecords();
  if (index?.of !== records) {
    const files = new Map<string, string[]>();
    for (const rec of records.values()) {
      if (rec.kind !== "asset") continue;
      const key = documentPath(rec.path);
      files.set(key, [...files.get(key) ?? [], rec.path]);
    }
    index = { of: records, files };
  }
  return index.files.get(path) ?? [];
}

function recordsFor(path: string, edition: Edition | undefined): PathRecord[] {
  const [slug, ...file] = path.split("/");
  const own = edition && `${slug}/${edition.rendition}/${edition.lang}/${file.join("/")}#asset`;
  // The text rendition before the audio one, as the server resolves them.
  const paths = [...listed(path)].sort((a, b) =>
    Number(b === own) - Number(a === own) ||
    Number(b.startsWith(`${slug}/text/`)) - Number(a.startsWith(`${slug}/text/`))
  );
  return paths.flatMap((known) => pathRecord(known) ?? []);
}

async function fileOf(rec: PathRecord): Promise<Blob | undefined> {
  for (const version of rec.next ? [rec, rec.next] : [rec]) {
    const row = await getBlobRecord(version.hash);
    if (!row?.data) continue;
    noteBlobAccess(row);
    return new Blob([row.data], { type: fileType(documentPath(rec.path)) });
  }
  return undefined;
}

/** The stored copy of a file; undefined when this device has none. */
export async function storedFile(path: string, edition?: Edition): Promise<Blob | undefined> {
  if (!replicaUsable()) return undefined;
  try {
    // A path this tab never heard of may be from a manifest that another applied.
    if (listed(path).length === 0 && !await rereadStaleIndex()) return undefined;
    const records = recordsFor(path, edition);
    for (const rec of records) {
      const file = await fileOf(rec);
      if (file) return file;
    }
    for (const rec of records) {
      const newer = await rereadRecord(rec);
      const file = newer && await fileOf(newer);
      if (file) return file;
    }
  } catch {
    // Without the database, the server has it.
  }
  return undefined;
}
