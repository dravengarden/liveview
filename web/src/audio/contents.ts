import { isLikelyOffline } from "@/connectivity.ts";
import { voicePreferenceKey } from "./voice-model.domain";
import type { TreeNode } from "@/types/content.domain";
import { contentFetch } from "@/native-sync";
import { remoteUrl } from "@/apiBase";
import type { ReadableStore } from "@/_store/store.domain.ts";
import { voicePreference } from "@/signals.ts";
import { cacheReplicaMetadata } from "@/replica/resolve";
import { onPathIndexAdopted, pathRecordByUrl } from "@/replica/manifest";
import { scheduleAdoption } from "@/replica/adopt";
import { getBlobRecord } from "@/replica/blobs";
import { storeBody } from "@/replica/storage";
import { isListAt } from "@/replica/body-check";
import { listedVersion } from "@/replica/update.domain";
import { recordedContents } from "./recordings.ts";
import { onPathsUpdated } from "@/replica/path-index.ts";
import { contentsSnapshotScope } from "./contents.domain";

/** Titles and audio metadata have the same load and offline-cache lifecycle. */
export async function loadContentsTree(book: string, rendition: string, fresh = false): Promise<TreeNode[]> {
  const path = `/api/contents/${encodeURIComponent(book)}?rendition=${encodeURIComponent(rendition)}`;
  const response = await (fresh
    ? fetch(remoteUrl(path), { cache: "no-store", signal: AbortSignal.timeout(5000) })
    : contentFetch(path)).catch(() => null);
  if (response?.ok) {
    const answer: unknown = await response.json();
    if (!isListAt(path, answer)) throw new Error("Contents unavailable");
    // SAFETY: checked just now, as far as the shelf and the reader depend on it.
    const tree = answer as TreeNode[];
    if (fresh) {
      // Contents is a synthetic DAG list identity. Persist in the same blob row
      // that a cold offline read resolves, not the URL-only metadata fallback.
      const known = pathRecordByUrl(path);
      if (known?.kind === "list") {
        // The answer is what the server lists, so it completes a waiting update.
        const record = listedVersion(known);
        try {
          const data = new TextEncoder().encode(JSON.stringify(tree)).buffer;
          const previous = await getBlobRecord(record.hash);
          await storeBody({
            hash: record.hash, kind: record.kind, bytes: data.byteLength, data,
            pinned: previous?.pinned ?? 0, present: 1, mtime: Date.now(),
          });
          scheduleAdoption();
        } catch { /* A cache failure must not hide a successful server snapshot. */ }
      } else {
        await cacheReplicaMetadata(path, tree);
      }
    }
    return tree;
  }
  if (fresh) throw new Error("Contents refresh unavailable");
  // Old servers and offline replicas may only have the legacy title spine.
  const legacy = await contentFetch(`/api/tree?rendition=${encodeURIComponent(rendition)}`);
  if (!legacy.ok) throw new Error("Contents unavailable");
  return await legacy.json() as TreeNode[];
}

/** Refresh immutable identities on entry/root changes, then poll only unfinished
 * synthesis. Keep titles and audio together, including the offline snapshot.
 * Reports each new snapshot until the returned function is called. */
export function watchContents(
  initial: TreeNode[],
  book: string,
  rendition: string,
  report: (tree: TreeNode[]) => void,
): () => void {
  const pending = (nodes: TreeNode[]): boolean => nodes.some(node =>
    Object.values(node.audio ?? {}).some(chapter => chapter.voices.some(voice => voice.status === "queued" || voice.status === "running")) || pending(node.children));
  let latest = initial;
  const publish = (): void => report(rendition === "text" ? recordedContents(book, latest) : latest);
  let cancelled = false;
  let inFlight = false;
  let dirty = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const refresh = async (): Promise<void> => {
    if (cancelled || document.hidden || isLikelyOffline()) return;
    if (inFlight) { dirty = true; return; }
    clearTimeout(timer);
    inFlight = true;
    try {
      const next = await loadContentsTree(book, rendition, true);
      if (!cancelled) {
        latest = contentsSnapshotScope(initial, next, book);
        publish();
        if (pending(next)) timer = setTimeout(() => void refresh(), 5000);
      }
    } catch {
      // Preserve the complete snapshot. Reconnection/foreground can wake this
      // earlier without rapid retries while the server is unreachable.
      if (!cancelled) timer = setTimeout(() => void refresh(), 30_000);
    } finally {
      inFlight = false;
      if (dirty && !cancelled) {
        dirty = false;
        clearTimeout(timer);
        timer = setTimeout(() => void refresh(), 200);
      }
    }
  };
  const wake = (): void => { void refresh(); };
  publish();
  const unsubscribe = onPathIndexAdopted(() => { publish(); wake(); });
  const updated = onPathsUpdated(rows => {
    if (rows.some(row => row.kind === "document" && row.path.startsWith(book + "/"))) publish();
  });
  document.addEventListener("visibilitychange", wake);
  globalThis.addEventListener("online", wake);
  wake();
  return () => {
    cancelled = true;
    clearTimeout(timer);
    unsubscribe();
    updated();
    document.removeEventListener("visibilitychange", wake);
    globalThis.removeEventListener("online", wake);
  };
}

function contentsPreference(bookSlug: string | undefined, rendition: string, lang: string | undefined): string | null {
  return bookSlug && lang ? localStorage.getItem(voicePreferenceKey({ bookSlug, rendition, lang, bookLabel: "", cover: false, chapterPath: "", chapterLabel: "" })) : null;
}

/** The locally stored voice of one edition; a server push updates it too. */
export function voicePreferenceStore(
  book: string | undefined,
  rendition: string,
  lang: string,
): ReadableStore<string | null> {
  return {
    get: () => contentsPreference(book, rendition, lang),
    subscribe: listener => voicePreference.subscribe(listener),
  };
}
