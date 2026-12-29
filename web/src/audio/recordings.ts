// Join the committed document to playback locally. Speech and contents
// snapshots remain usable by older readers even after an offline update.
import { storedDocument } from "@/replica/document.ts";
import { pathRecord, recordedDocuments } from "@/replica/path-index.ts";
import type { Recording } from "@/replica/schema.domain.ts";
import type { TreeNode } from "@/types/content.domain.ts";
import type { ChapterVoices, SpeechCatalog, VoiceChoice } from "./voice-model.domain.ts";

export const RECORDED = "@recording";

function recorded(id: string, pair: Recording, speech?: ChapterVoices): ChapterVoices {
  const recording: VoiceChoice = {
    id: RECORDED, label: "Recording", status: "ready", audio_hash: pair.sound,
    marks_hash: pair.bundle, bytes: pair.bytes, seconds: pair.durationMs / 1000,
  };
  return { ...(speech ?? { id, voices: [], default_voice: RECORDED }), recording };
}

/** The current page must actually be readable. A chapter still waiting
 * for its stylesheet plays the legacy narration with the legacy page. */
export async function recordedCatalog(book: string, speech: SpeechCatalog | null, current?: string): Promise<SpeechCatalog | null> {
  const pages = recordedDocuments(book);
  if (!pages?.size) return speech;
  const chapters = new Map(speech?.chapters.map(chapter => [chapter.id, chapter]));
  for (const [path, pair] of pages) {
    const id = path.slice(book.length + 1);
    if (current === id) {
      const stored = await storedDocument(path, true).catch(() => undefined);
      if (!stored || stored.hash !== pathRecord(path + "#document")?.hash) continue;
    }
    chapters.set(id, recorded(id, pair, chapters.get(id)));
  }
  return { ...(speech ?? { policies: {}, installed_voices: [], bitrates_kbps: [] }), chapters: [...chapters.values()] };
}

/** The audio planner needs both addresses even before the page is downloaded. */
export function recordedContents(book: string, tree: TreeNode[]): TreeNode[] {
  const pages = recordedDocuments(book);
  if (!pages?.size) return tree;
  const byPath = new Map<string, Map<string, Recording>>();
  for (const [path, pair] of pages) {
    const [, , lang, ...parts] = path.split("/");
    if (!lang) continue;
    const key = book + "/" + parts.join("/");
    const editions = byPath.get(key) ?? new Map<string, Recording>();
    editions.set(lang, pair);
    byPath.set(key, editions);
  }
  const visit = (node: TreeNode): TreeNode => {
    const editions = byPath.get(node.path);
    if (!editions) return node.children.length ? { ...node, children: node.children.map(visit) } : node;
    const audio = { ...node.audio };
    for (const [lang, pair] of editions) {
      audio[lang] = recorded(`text/${lang}/${node.path.slice(book.length + 1)}`, pair, audio[lang]);
    }
    return { ...node, audio };
  };
  return tree.map(visit);
}
