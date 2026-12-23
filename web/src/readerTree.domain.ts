// Pure navigation over a rendition spine (`TreeNode` forest): lookups, the
// first readable chapter, and the ordered playback queue.

import type { Track } from "@/audio/playback.domain";
import type { TreeNode } from "@/types/content.domain";

export function hasFilePath(nodes: TreeNode[], target: string): boolean {
  for (const node of nodes) {
    if (!node.is_dir && node.path === target) return true;
    if (node.is_dir && hasFilePath(node.children, target)) return true;
  }
  return false;
}

export function findNode(nodes: TreeNode[], target: string): TreeNode | null {
  for (const node of nodes) {
    if (node.path === target) return node;
    if (node.is_dir) {
      const found = findNode(node.children, target);
      if (found !== null) return found;
    }
  }
  return null;
}

export function findFirstFile(nodes: TreeNode[]): string | null {
  for (const node of nodes) {
    if (!node.is_dir) {
      return node.path;
    }
  }
  for (const node of nodes) {
    if (node.is_dir) {
      const found = findFirstFile(node.children);
      if (found !== null) {
        return found;
      }
    }
  }
  return null;
}

/** Flatten a rendition spine into ordered chapter tracks — the playback queue
 *  for next/prev + auto-advance. Leaf files in depth-first (reading) order. */
export function flattenTracks(nodes: TreeNode[], uiLang: string): Track[] {
  const out: Track[] = [];
  const walk = (ns: TreeNode[]): void => {
    for (const n of ns) {
      if (n.is_dir) walk(n.children);
      else {out.push({
          path: n.path,
          label: (uiLang && n.titles?.[uiLang]) || n.name,
        });}
    }
  };
  walk(nodes);
  return out;
}

/** First non-dir leaf under a tree node (depth-first), or null. */
export function firstLeafPath(node: TreeNode): string | null {
  if (!node.is_dir) return node.path;
  for (const child of node.children ?? []) {
    const p = firstLeafPath(child);
    if (p) return p;
  }
  return null;
}
