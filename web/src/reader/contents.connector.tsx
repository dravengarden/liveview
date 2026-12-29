import { useAtomSet, useAtomValue } from "@effect/atom-react";
import { type ReactNode, useCallback, useMemo, useRef, useState } from "react";
import { i18n } from "@/i18n/i18n.model.ts";
import { bookAudioTexts } from "@/playback/book-audio-texts.domain.ts";
import {
  allowMobileAudio,
  audioCache,
  playbackTransport,
  requestBookAudio,
  retryAudioDownloads,
} from "@/playback/playback.model.ts";
import { allExpanded, bookAudioCache, clockText, contentsNodes, deployStamps } from "./contents.domain.ts";
import { mountContents } from "./contents.model.ts";
import { ContentsHeader } from "./ContentsHeader.view.tsx";
import type { BookAudioViewProps } from "@/playback/book-audio.view.tsx";
import { ContentsTree } from "./ContentsTree.view.tsx";
import {
  chapterAudio,
  contentsTree,
  loadedHere,
  noBookAudio,
  openBook,
  openBookAudio,
  openLangs,
  openSlug,
  playingPath,
  readerLocation,
  readerNavigation,
  unavailableChapters,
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

/** The switch of the book for the contents; nothing once all of it is made. */
function useBookAudioSwitch(visible: boolean): BookAudioViewProps | null {
  const { t } = useAtomValue(i18n);
  const { path, rendition, lang } = useAtomValue(readerLocation);
  const slug = useAtomValue(openSlug);
  const state = useAtomValue(visible ? openBookAudio : noBookAudio);
  const request = useAtomSet(requestBookAudio);
  if (slug === null || path === null || state === null || state.kind === "made") return null;
  const { text, failed, actions } = bookAudioTexts(state, t);
  return {
    text,
    failed,
    actions: actions.map(({ label, on }) => ({
      label,
      onClick: () =>
        request({ slug, request: { on, first: `${rendition}/${lang}/${path.slice(slug.length + 1)}` } }),
    })),
  };
}

export interface ContentsConnectorProps {
  /** The pane is on screen (the drawer keeps it mounted while closed). */
  readonly visible: boolean;
  /** The pane stays on screen, unlike the temporary drawer. */
  readonly persistent: boolean;
  /** A chapter was picked. */
  readonly onSelected: () => void;
}

/** The contents of the open book. */
export function ContentsConnector(
  { visible, persistent, onSelected }: ContentsConnectorProps,
): ReactNode {
  const { t, lang: uiLang } = useAtomValue(i18n);
  const { path, lang } = useAtomValue(readerLocation);
  const { openChapter, switchLang } = useAtomValue(readerNavigation);
  const book = useAtomValue(openBook);
  const langs = useAtomValue(openLangs);
  const playing = useAtomValue(playingPath);
  const tree = useAtomValue(contentsTree);
  const audio = useAtomValue(chapterAudio);
  const unavailable = useAtomValue(unavailableChapters);
  const loadedPath = useAtomValue(loadedHere)?.chapterPath ?? null;
  const cache = useAtomValue(audioCache);
  const retryAudio = useAtomSet(retryAudioDownloads);
  const allowMobile = useAtomSet(allowMobileAudio);
  const [atoms] = useState(mountContents);
  const pane = useAtomValue(atoms.pane);
  const expanded = useAtomValue(atoms.expanded);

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
  const bookSwitch = useBookAudioSwitch(visible);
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
            useMobileData: t("audioCache.useMobileData"),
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
            waiting: downloads.waiting,
          }}
          onRetryAudio={() => retryAudio()}
          onUseMobileData={() => book && allowMobile(book.slug)}
          bookAudio={bookSwitch}
        />
      }
    />
  );
}
