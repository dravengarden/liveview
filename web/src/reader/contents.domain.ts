// The contents list of a book, resolved from its tree to what the rows show.
// Selection, expansion and the now-playing mark stay out of the rows: they
// change far more often than the titles do.

import type { ChapterAudioInfo } from "@/audio/contents.domain";
import type { AudioCacheState } from "@/audio/preload.domain";
import type { Language, Translate } from "@/i18n/i18n.domain.ts";
import { localeDescriptor } from "@/locales/registry.domain";
import type { TreeNode } from "@/types/content.domain";

export interface RowAudio {
  /** The chapter loaded in the engine: its live clock leads the line. */
  readonly current: boolean;
  /** Length or state, and the voice. */
  readonly detail: string;
  readonly failed: boolean;
  /** Whether this device holds the audio; null where that is not tracked. */
  readonly cache: { readonly state: AudioCacheState | "checking"; readonly label: string } | null;
}

export interface ContentsNode {
  readonly path: string;
  readonly label: string;
  readonly isDir: boolean;
  /** Offline and not downloaded: still tappable, just visibly out of reach. A
   *  folder when nothing in it can be opened. */
  readonly unavailable: boolean;
  readonly audio: RowAudio | null;
  readonly children: readonly ContentsNode[];
}

export interface ContentsScope {
  readonly t: Translate;
  /** The edition whose titles are shown. */
  readonly lang: string | undefined;
  /** Offline: whether a chapter is not downloaded (absent when online). */
  readonly unavailable: ((path: string) => boolean) | undefined;
  readonly audio: ReadonlyMap<string, ChapterAudioInfo>;
  /** The chapter of this book, rendition and edition the engine has loaded. */
  readonly loadedPath: string | null;
  /** The device's audio files by hash; null where they are not tracked. */
  readonly cache: ReadonlyMap<string, AudioCacheState> | null;
}

export function clockText(seconds: number): string {
  const total = Math.max(0, Math.round(seconds));
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, "0")}`;
}

function rowAudio(
  info: ChapterAudioInfo | undefined,
  current: boolean,
  { t, cache }: ContentsScope,
): RowAudio | null {
  if (!info && !current) return null;
  const status = info?.voice.status;
  const state = status === "ready"
    ? t("sidebar.audioReady")
    : status === "running"
    ? t("sidebar.generating")
    : status === "queued"
    ? t("sidebar.queued")
    : status === "failed"
    ? t("sidebar.failed")
    : t("sidebar.notGenerated");
  const lead = !current && info?.seconds !== undefined ? clockText(info.seconds) : state;
  const cached = cache?.get(info?.voice.audio_hash ?? "") ?? "checking";
  return {
    current,
    detail: info && (!current || status !== "ready") ? `${lead} · ${info.voice.label}` : "",
    failed: status === "failed",
    cache: cache && status === "ready"
      ? { state: cached, label: t(`audioCache.${cached}`) }
      : null,
  };
}

export function contentsNodes(tree: readonly TreeNode[], scope: ContentsScope): ContentsNode[] {
  return tree.map((node) => {
    const children = contentsNodes(node.children, scope);
    return {
      path: node.path,
      // Book-spine chapters carry per-language titles; show the current
      // edition's, falling back to `name` (the default edition's title) for
      // untranslated chapters and for plain file-tree nodes without titles.
      label: (scope.lang && node.titles?.[scope.lang]) || node.name,
      isDir: node.is_dir,
      unavailable: node.is_dir
        ? children.length > 0 && children.every((child) => child.unavailable)
        : scope.unavailable?.(node.path) ?? false,
      audio: node.is_dir
        ? null
        : rowAudio(scope.audio.get(node.path), scope.loadedPath === node.path, scope),
      children,
    };
  });
}

/** How much of the book's audio is on this device. */
export function bookAudioCache(
  audio: ContentsScope["audio"],
  cache: ReadonlyMap<string, AudioCacheState>,
): {
  readonly done: number;
  readonly total: number;
  readonly failed: boolean;
  /** The rest of the book waits for the reader's word to use mobile data. */
  readonly waiting: boolean;
} {
  const states = [...audio.values()]
    .map((info) => info.voice.audio_hash && cache.get(info.voice.audio_hash));
  return {
    done: states.filter((state) => state === "cached").length,
    total: audio.size,
    failed: states.includes("failed"),
    waiting: states.includes("waiting-consent"),
  };
}

export function folderPaths(nodes: readonly TreeNode[]): string[] {
  return nodes.flatMap((node) => (node.is_dir ? [node.path, ...folderPaths(node.children)] : []));
}

/** The folders that must be open to show `target`, outermost first. */
export function parentPaths(nodes: readonly TreeNode[], target: string): string[] {
  const search = (level: readonly TreeNode[], ancestors: string[]): string[] | null => {
    for (const node of level) {
      if (node.path === target) return ancestors;
      const found = node.is_dir ? search(node.children, [...ancestors, node.path]) : null;
      if (found) return found;
    }
    return null;
  };
  return search(nodes, []) ?? [];
}

/** A unix-ms deploy stamp as a locale date, or null when unset (0). */
function stampDate(ms: number | undefined, lang: Language): string | null {
  if (!ms) return null;
  return new Date(ms).toLocaleDateString(localeDescriptor(lang).htmlLang, {
    year: "numeric",
    month: "short",
    day: "numeric",
  });
}

/** When the book appeared and last changed; empty when unstamped. */
export function deployStamps(
  { created, updated }: { created: number | undefined; updated: number | undefined },
  lang: Language,
  t: Translate,
): string {
  const added = stampDate(created, lang);
  const changed = updated === created ? null : stampDate(updated, lang);
  return [
    added && t("landing.added", { date: added }),
    changed && t("landing.updated", { date: changed }),
  ].filter(Boolean).join(" · ");
}

export function allExpanded(tree: readonly TreeNode[], expanded: ReadonlySet<string>): boolean {
  const folders = folderPaths(tree);
  return folders.length > 0 && folders.every((path) => expanded.has(path));
}

export interface PaneInput {
  readonly tree: readonly TreeNode[];
  /** What the list reveals: the playing chapter when audio is going (the
   *  reader is a window onto the engine), else the viewed chapter. */
  readonly focusPath: string | null;
  /** The pane stays on screen, unlike the temporary drawer. */
  readonly persistent: boolean;
  readonly expanded: ReadonlySet<string>;
}
