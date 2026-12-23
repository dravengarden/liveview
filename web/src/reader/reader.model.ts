// What the reader shows, derived from where it is and from the catalog, and the
// session that keeps the page, the widget and the playback engine in step.

import { Effect } from "effect";
import { Atom } from "effect/reactivity";
import { serviceAtom, storeAtom, writableStoreAtom } from "@/app/store-atom.ts";
import type { NowPlaying, Track } from "@/audio/playback.domain.ts";
import { I18n } from "@/i18n/i18n.service.ts";
import { Playback } from "@/playback/playback.service.ts";
import { findNode, flattenTracks } from "@/readerTree.domain";
import { DevicePreferences } from "@/settings/settings.service.ts";
import type { Book, LangInfo, RenditionInfo, TreeNode } from "@/types/content.domain";
import { spineKey } from "./catalog.domain.ts";
import { bookSlugOf } from "./location.domain.ts";
import { shelfProgress } from "./progress.domain.ts";
import { engineShouldLoad, followEngine, narrates, onPlayingBook } from "./readAlong.domain.ts";
import {
  Notices,
  ReaderCatalog,
  ReaderNavigation,
  ReaderPage,
  ReadingPositions,
} from "./reader.service.ts";

export const readerNavigation = serviceAtom("reader navigation", ReaderNavigation);
export const readingPositions = serviceAtom("reading positions", ReadingPositions);
export const readerCatalog = serviceAtom("reader catalog", ReaderCatalog);

export const readerLocation = storeAtom(
  "reader location",
  Effect.map(ReaderNavigation, (s) => s.location),
);
export const readerChapter = storeAtom(
  "reader chapter",
  Effect.map(ReaderNavigation, (s) => s.chapter),
);
export const notice = writableStoreAtom("notice", Effect.map(Notices, (s) => s.current));

export const books = storeAtom("books", Effect.map(ReaderCatalog, (s) => s.books));
const textForest = storeAtom("text contents", Effect.map(ReaderCatalog, (s) => s.textForest));
const audioForest = storeAtom("audio contents", Effect.map(ReaderCatalog, (s) => s.audioForest));
const spines = storeAtom("book contents", Effect.map(ReaderCatalog, (s) => s.spines));
const recent = storeAtom("recent progress", Effect.map(ReaderCatalog, (s) => s.recent));

/** The page's fixed facts and gestures. */
export const readerPage = serviceAtom("reader page", ReaderPage);
export const pageResumes = storeAtom("page resumes", Effect.map(ReaderPage, (s) => s.resumes));
export const readsOffline = storeAtom("reads offline", Effect.map(ReaderPage, (s) => s.offline));

// State of other features, read from its owning Service: a Model cannot import
// another Model.
const uiLang = storeAtom("reader ui language", Effect.map(I18n, (s) => s.language));
const readingLayout = storeAtom(
  "reader layout",
  Effect.map(DevicePreferences, (s) => s.readingLayout),
);
const transport = storeAtom("reader transport", Effect.map(Playback, (s) => s.transport));
const spokenLine = storeAtom("reader spoken line", Effect.map(Playback, (s) => s.readAlong));
const engine = serviceAtom("reader engine", Effect.map(Playback, (s) => s.commands));

/** The chapter loaded in the engine. */
export const nowPlaying = Atom.make((get) => get(transport).nowPlaying);

/** The chapter shown, or null on the shelf. */
export const openPath = Atom.make((get) => get(readerLocation).path);
/** The open book, or null on the shelf. */
export const openSlug = Atom.make((get) => {
  const path = get(openPath);
  return path === null ? null : bookSlugOf(path);
});
export const openBook: Atom.Atom<Book | null> = Atom.make((get) => {
  const slug = get(openSlug);
  return get(books).find((b) => b.slug === slug) ?? null;
});

/** The rendition on screen. Its language list is the switcher's: each rendition
 *  carries its own. */
export const openRendition: Atom.Atom<RenditionInfo | null> = Atom.make((get) => {
  const book = get(openBook);
  const { rendition } = get(readerLocation);
  const renditions = book?.renditions ?? [];
  return renditions.find((r) => r.kind === rendition) ??
    renditions.find((r) => r.kind === book?.default_rendition) ??
    renditions[0] ?? null;
});
const NO_LANGS: readonly LangInfo[] = [];
export const openLangs = Atom.make((get) => get(openRendition)?.langs ?? NO_LANGS);

const openSpine: Atom.Atom<TreeNode[] | undefined> = Atom.make((get) => {
  const slug = get(openSlug);
  return slug === null ? undefined : get(spines)[spineKey(slug, get(readerLocation).rendition)];
});

/** The contents of the open book. */
export const openContents: Atom.Atom<TreeNode[]> = Atom.make((get) => {
  const root = get(openSpine)?.find((n) => n.path === get(openSlug));
  if (!root) return [];
  // "book" mode (book.toml-driven) renders a clean titled spine: the book label
  // already heads the page, so the single root folder is redundant — surface its
  // chapters directly. "docs" mode renders the raw filesystem tree and keeps the
  // root for context.
  return get(openBook)?.manifest ? root.children : [root];
});

export const openBookLabel = Atom.make((get) => get(openBook)?.label ?? get(openSlug) ?? "");

/** The open chapter's display title (current UI edition, falling back to the
 *  node name, then the file name): always says WHERE you are. */
export const openChapterLabel = Atom.make((get) => {
  const path = get(openPath);
  if (path === null) return "";
  const node = findNode(get(openSpine) ?? get(textForest), path);
  // No spine node (offline before a new book's spine is cached): the book title
  // says where you are better than a raw "README.md".
  return (node && (node.titles?.[get(uiLang)] || node.name)) ||
    get(openBookLabel) || path.split("/").pop() || "";
});

const chapterTracks: Atom.Atom<Track[]> = Atom.make((get) =>
  flattenTracks(get(openContents), get(uiLang))
);

export interface Neighbours {
  readonly prev: Track | undefined;
  readonly next: Track | undefined;
}

/** The chapters before and after this one in the rendition's order, or null when
 *  there are none. */
export const neighbours: Atom.Atom<Neighbours | null> = Atom.make((get) => {
  const tracks = get(chapterTracks);
  const at = tracks.findIndex((c) => c.path === get(openPath));
  if (at < 0) return null;
  const prev = tracks[at - 1];
  const next = tracks[at + 1];
  return prev || next ? { prev, next } : null;
});

/** The chapter the ENGINE is playing in the open book — the contents' playing
 *  mark. The audiobook reader is a window onto the engine, while `openPath` is
 *  the VIEWED chapter; the two drift apart when the engine advances in the
 *  background, so the mark follows the engine directly. */
export const playingPath = Atom.make((get) => {
  const playing = get(nowPlaying);
  return playing !== null && playing.bookSlug === get(openSlug) &&
      playing.rendition === get(openRendition)?.kind
    ? playing.chapterPath
    : null;
});

/** On the playing book's audio page, whose reader already has full controls. */
export const onPlayingPage = Atom.make((get) =>
  onPlayingBook(get(nowPlaying), get(readerLocation))
);

/** The engine is reading the open text chapter aloud, playing OR paused. */
export const readingAloud = Atom.make((get) => narrates(get(nowPlaying), get(openPath)));

/** What the in-place highlight follows besides the clock. */
export const narration = Atom.make((get) => ({
  path: get(openPath),
  nowPlaying: get(nowPlaying),
  playing: get(transport).playing,
  engineIdx: get(spokenLine).currentIdx,
}));

/** The open chapter as the engine loads it, with the book's order as queue. */
export const openNarration: Atom.Atom<
  { readonly chapter: Omit<NowPlaying, "chapterLabel">; readonly queue: Track[] } | null
> = Atom.make((get) => {
  const book = get(openBook);
  const { path, lang, rendition } = get(readerLocation);
  if (!book || path === null) return null;
  return {
    chapter: {
      bookSlug: book.slug,
      bookLabel: book.label,
      cover: book.cover,
      chapterPath: path,
      lang,
      rendition,
    },
    queue: get(chapterTracks),
  };
});

/** Reading and listening progress by book, for the shelf cards. */
export const progressBySlug = Atom.make((get) =>
  shelfProgress(get(recent), get(textForest), get(audioForest), get(uiLang))
);

/** Name the window after what is being read: it shows in the browser tab,
 *  history, and the iOS app switcher, where a raw `<slug>/<file>.md` path means
 *  nothing. */
export const windowTitle = Atom.make((get) => {
  if (get(openPath) === null) return "LiveView";
  const chapter = get(openChapterLabel);
  const book = get(openBookLabel);
  return chapter && chapter !== book ? `${chapter} · ${book}` : chapter || book || "LiveView";
});

/** Keeps the page around the reader in step with it. Mount once, for as long as
 *  the app runs. */
export const readerSession = Atom.make((get) => {
  const page = get.once(readerPage);
  const catalog = get.once(readerCatalog);
  get.addFinalizer(page.start());
  get.addFinalizer(get.once(readingPositions).start());
  get.addFinalizer(
    get.once(readerNavigation).start({ uiLanguage: () => get.registry.get(uiLang) }),
  );
  void catalog.load();

  // Reading progress made since the last visit shows whenever the shelf does.
  get.subscribe(openSlug, (slug) => {
    if (slug === null) void catalog.refreshRecent();
  }, { immediate: true });
  get.subscribe(windowTitle, page.setTitle, { immediate: true });
  get.subscribe(
    Atom.make((get) => get(readingLayout).fontScale),
    page.setFontScale,
    { immediate: true },
  );
  get.subscribe(
    Atom.make((get) => ({ books: get(books), progress: get(progressBySlug) })),
    ({ books, progress }) => page.publishWidget(books, progress),
    { immediate: true },
  );
  // A fresh load that pulled a newer playback position from another device says so.
  get.subscribe(Atom.make((get) => get(transport).syncNotice), (synced) => {
    if (synced) get.registry.set(notice, { kind: "synced", text: synced.message });
  }, { immediate: true });
});

/** Keeps the view and the playback engine on the same chapter; the two rules are
 *  in readAlong.domain.ts. Mount it once the engine is up. */
export const engineSession = Atom.make((get) => {
  const { playChapter } = get.once(engine);
  const { openFile, followAudioChapter } = get.once(readerNavigation);

  // View → engine: viewing an audio chapter makes the engine play it, with the
  // audio spine as its queue. This follows the VIEW only and reads the engine's
  // chapter without following it: an engine-led change (transport next/prev, or
  // auto-advance) would otherwise run it while the view is still on the old
  // chapter, drag the engine back, and leapfrog with the rule below forever.
  get.subscribe(
    Atom.make((get) => ({
      view: { ...get(readerLocation), slug: get(openSlug) },
      narration: get(openNarration),
      ready: get(openContents).length > 0,
    })),
    ({ view, narration, ready }) => {
      const loaded = get.registry.get(nowPlaying)?.chapterPath ?? null;
      if (narration && engineShouldLoad(view, ready, loaded)) {
        playChapter(narration.chapter, narration.queue);
      }
    },
    { immediate: true },
  );

  // Engine → view: carry the page into the next chapter while following along.
  let synced: string | null = null;
  get.subscribe(
    Atom.make((get) => ({
      view: { slug: get(openSlug), rendition: get(openRendition)?.kind, path: get(openPath) },
      playing: get(nowPlaying),
    })),
    ({ view, playing }) => {
      const step = followEngine(view, playing, synced);
      synced = step.synced;
      if (!step.follow) return;
      const { chapterPath, lang, rendition } = step.follow;
      // Audio renders off the engine: just move the page. Read-aloud loads the
      // next chapter's text, so the in-place highlight carries into it.
      if (rendition === "audio") followAudioChapter(chapterPath);
      else openFile(chapterPath, lang, "text", "engine");
    },
    { immediate: true },
  );
});
