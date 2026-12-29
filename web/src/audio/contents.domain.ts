// Pure projections over a rendition's contents tree and its audio metadata.

import type { TreeNode } from "@/types/content.domain";
import { selectPreferredVoice, type VoiceChoice } from "./voice-model.domain";

export interface ChapterAudioInfo {
  voice: VoiceChoice;
  seconds?: number;
}

/** Book mode hides the book root; docs mode retains it across refreshes. */
export function contentsSnapshotScope(initial: TreeNode[], next: TreeNode[], book: string): TreeNode[] {
  const root = next.find(node => node.path === book);
  if (!root) return initial;
  return initial.some(node => node.path === book) ? [root] : root.children;
}

/** Every chapter of a contents tree in reading order, with audio or without. */
export function contentsSpine(tree: readonly TreeNode[]): string[] {
  return tree.flatMap((node) => [...(node.is_dir ? [] : [node.path]), ...contentsSpine(node.children)]);
}

/** Synchronous projection: opening contents never fetches or clears row details. */
export function contentsAudio(
  tree: TreeNode[],
  lang: string | undefined,
  preference: string | null,
  selectedVoice?: string,
  playingPath?: string,
): ReadonlyMap<string, ChapterAudioInfo> {
  const rows = new Map<string, ChapterAudioInfo>();
  const visit = (nodes: TreeNode[]): void => {
    for (const node of nodes) {
      const chapter = lang ? node.audio?.[lang] : undefined;
      const voice = chapter && selectPreferredVoice(chapter, preference, node.path === playingPath ? selectedVoice : undefined);
      if (voice) rows.set(node.path, { voice, ...(voice.seconds !== undefined ? { seconds: voice.seconds } : {}) });
      visit(node.children);
    }
  };
  visit(tree);
  return rows;
}
