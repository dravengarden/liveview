import { getBlobRecord } from "@/replica/blobs";
import { storedHashes } from "@/replica/stored-hashes.ts";
import { allPathRecords, pathRecord, pathRecords } from "@/replica/path-index";
import { replicaUsable } from "@/replica/policy";
import { chapterOf, groupPaths, transcriptHash } from "@/replica/update.domain";
import { type KeptAudio, type KeptBook, NOTHING_KEPT } from "./kept-audio.domain";

/** The recordings of one book that outlived an update. Costs no database read
 *  for a book without any, which is the usual case. */
export async function keptBookAudio(slug: string): Promise<KeptBook> {
  const held = allPathRecords().filter((rec) =>
    rec.kind === "audio" && !rec.path.endsWith("#audio@recording") && (rec.next || rec.unlisted) && rec.path.startsWith(`${slug}/`)
  );
  if (held.length === 0 || !replicaUsable()) return NOTHING_KEPT;
  try {
    const { present } = await storedHashes();
    const chapters = new Map<string, KeptAudio[]>();
    for (const rec of held) {
      if (!present.has(rec.hash)) continue;
      const marks = groupPaths(rec).map(pathRecord).find((member) => member?.kind === "marks");
      const fits = rec.madeFor === undefined || rec.madeFor === transcriptHash(pathRecords(), rec.path);
      const doc = chapterOf(rec.path);
      const chapter = doc.slice(slug.length + 1);
      const kept: KeptAudio = {
        audioHash: rec.hash,
        audioBytes: rec.bytes,
        marksHash: fits && marks && present.has(marks.hash) ? marks.hash : undefined,
        voice: (await getBlobRecord(rec.hash))?.voice,
        standard: rec.path === `${doc}#audio`,
        replacedBy: rec.next?.hash,
      };
      chapters.set(chapter, [...chapters.get(chapter) ?? [], kept]);
    }
    return { chapters, stored: (hash) => present.has(hash) };
  } catch {
    // Without the database the player streams, as for any other audio.
    return NOTHING_KEPT;
  }
}
