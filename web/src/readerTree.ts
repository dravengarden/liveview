// Loading a book's spine to find its first chapter. The pure tree navigation
// lives in readerTree.domain.ts.

import { contentFetch } from "@/native-sync";
import type { TreeNode } from "@/types/content.domain";
import { firstLeafPath } from "./readerTree.domain";

/**
 * The real first spine chapter of `slug` for a rendition, from the cached tree.
 * Used to self-heal a dead entry path: a brand-new book with no reading progress
 * falls back to `<slug>/README.md` (which authored books — `00-introduction.md`
 * spine, no README — don't have), and a cross-book resume can carry the previous
 * book's path; either 404s. `/api/tree` is cache-first (prefetchTrees warms it),
 * so this stays offline-safe — and a 404 only happens online anyway.
 */
export async function resolveFirstChapter(
  slug: string,
  rendition: string,
): Promise<string | null> {
  try {
    const res = await contentFetch(
      `/api/tree?rendition=${encodeURIComponent(rendition)}`,
    );
    if (!res.ok) return null;
    const forest = (await res.json()) as TreeNode[];
    const book = forest.find((n) => n.path === slug);
    return book ? firstLeafPath(book) : null;
  } catch {
    return null;
  }
}
