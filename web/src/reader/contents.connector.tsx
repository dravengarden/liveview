import { useAtomValue } from "@effect/atom-react";
import { type ReactNode, useCallback, useMemo, useRef, useState } from "react";
import { audioCacheAvailable, audioPreloader, useAudioCache } from "@/audio/cache";
import { contentsPreference } from "@/audio/contents";
import { contentsAudio } from "@/audio/contents.domain";
import { i18n } from "@/i18n/i18n.model.ts";
import { playbackTransport } from "@/playback/playback.model.ts";
import type { TreeNode } from "@/types/content.domain";
import { allExpanded, bookAudioCache, clockText, contentsNodes, deployStamps } from "./contents.domain.ts";
import { mountContents } from "./contents.model.ts";
import { ContentsHeader } from "./ContentsHeader.view.tsx";
import { ContentsTree } from "./ContentsTree.view.tsx";
import {
  nowPlaying,
  openBook,
  openLangs,
  openSlug,
  playingPath,
  readerLocation,
  readerNavigation,
} from "./reader.model.ts";
import { useAudioTime } from "./useAudioTime.ts";

/** Position in the chapter loaded in the engine. The only part of the contents a
 *  clock tick renders, and only while the pane is on screen. */
function RowClock({ visible }: { readonly visible: boolean }): ReactNode {
  const { t } = useAtomValue(i18n);
  const { currentTime, duration } = useAudioTime(visible);
  const { playing, loading, rate } = useAtomValue(playbackTransport);
  if (!duration || loading) return t("audioCache.loading");
  const remaining = t("sidebar.remaining", {
    time: clockText((duration - currentTime) / rate),
    rate: String(rate),
  });
  return `${t(playing ? "sidebar.playing" : "sidebar.paused")} · ${clockText(currentTime)} / ${
    clockText(duration)
  } · ${remaining}`;
}

export interface ContentsConnectorProps {
  /** The open book's contents, with its audio as synthesis progresses. */
  readonly tree: TreeNode[];
  /** The pane is on screen (the drawer keeps it mounted while closed). */
  readonly visible: boolean;
  /** The pane stays on screen, unlike the temporary drawer. */
  readonly persistent: boolean;
  /** Offline: whether a chapter is not downloaded. */
  readonly unavailable: ((path: string) => boolean) | undefined;
  /** A chapter was picked. */
  readonly onSelected: () => void;
}

/** The contents of the open book. */
export function ContentsConnector(
  { tree, visible, persistent, unavailable, onSelected }: ContentsConnectorProps,
): ReactNode {
  const { t, lang: uiLang } = useAtomValue(i18n);
  const { path, lang, rendition } = useAtomValue(readerLocation);
  const { openChapter, switchLang } = useAtomValue(readerNavigation);
  const slug = useAtomValue(openSlug);
  const book = useAtomValue(openBook);
  const langs = useAtomValue(openLangs);
  const playing = useAtomValue(playingPath);
  const loaded = useAtomValue(nowPlaying);
  const [atoms] = useState(mountContents);
  const pane = useAtomValue(atoms.pane);
  const expanded = useAtomValue(atoms.expanded);

  // The engine's own voice and chapter lead the audio lines only for the edition
  // that is loaded in it.
  const matching = loaded !== null && loaded.bookSlug === slug &&
      loaded.rendition === rendition && loaded.lang === lang
    ? loaded
    : null;
  const loadedPath = matching?.chapterPath ?? null;
  const voice = matching?.voice;
  const preference = contentsPreference(slug ?? undefined, rendition, lang);
  const audio = useMemo(
    () => contentsAudio(tree, lang, preference, voice, loadedPath ?? undefined),
    [tree, lang, preference, voice, loadedPath],
  );
  const cacheStates = useAudioCache();
  const cache = audioCacheAvailable() ? cacheStates : null;
  const nodes = useMemo(
    () => contentsNodes(tree, { t, lang, unavailable, audio, loadedPath, cache }),
    [tree, t, lang, unavailable, audio, loadedPath, cache],
  );

  const focusPath = playing ?? path;
  const mountList = useMemo(
    () => pane.mount({ tree, focusPath, persistent, expanded }),
    [pane, tree, focusPath, persistent, expanded],
  );
  // The rows keep one handler, whatever the surrounding shell passes in.
  const selected = useRef(onSelected);
  selected.current = onSelected;
  const select = useCallback((next: string) => {
    openChapter(next, "contents");
    selected.current();
  }, [openChapter]);
  const clock = useMemo(() => <RowClock visible={visible} />, [visible]);
  const downloads = cache && audio.size > 0 ? bookAudioCache(audio, cache) : null;

  return (
    <ContentsTree
      nodes={nodes}
      bookMode={book?.manifest ?? false}
      currentPath={path}
      playingPath={playing}
      expandedPaths={expanded}
      onSelect={select}
      onToggle={pane.toggle}
      clock={clock}
      mountList={mountList}
      stamps={deployStamps({ created: book?.created_at, updated: book?.updated_at }, uiLang, t)}
      header={
        <ContentsHeader
          labels={{
            contents: t("sidebar.contents"),
            expandAll: t("sidebar.expandAll"),
            collapseAll: t("sidebar.collapseAll"),
            reveal: t("sidebar.reveal"),
            language: t("sidebar.language"),
            retry: t("audioCache.retry"),
          }}
          persistent={persistent}
          allExpanded={allExpanded(tree, expanded)}
          onToggleAll={pane.toggleAll}
          canReveal={focusPath !== null}
          onReveal={pane.reveal}
          langs={langs}
          currentLang={lang}
          onSwitchLang={switchLang}
          audioCache={downloads && {
            summary: t("audioCache.book", { done: downloads.done, total: downloads.total }),
            failed: downloads.failed,
          }}
          onRetryAudio={() => {
            audioPreloader.retry();
            void audioPreloader.tick();
          }}
        />
      }
    />
  );
}
