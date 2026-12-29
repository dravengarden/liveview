// What the reader shows, derived from where it is and from the catalog, and the
// session that keeps the page, the widget and the playback engine in step.

import { persistent, tracked, trackedStream } from "@construct/runtime";
import { Effect, Stream } from "effect";
import { AsyncResult, Atom } from "effect/reactivity";
import { AppRuntime } from "@/app-runtime.ts";
import { serviceAtom, storeAtom, writableStoreAtom } from "@/app/store-atom.ts";
import { type BookAudioState, bookAudioState } from "@/audio/book-audio.domain.ts";
import { type BookAudioPlan, bookAudioPlan } from "@/audio/book-plan.domain.ts";
import { contentsAudio, contentsSpine } from "@/audio/contents.domain.ts";
import type { NowPlaying, Track } from "@/audio/playback.domain.ts";
import { I18n } from "@/i18n/i18n.service.ts";
import { Shelf } from "@/library/library.service.ts";
import { BookNarration, OfflineAudio, Playback } from "@/playback/playback.service.ts";
import { findNode, flattenTracks } from "@/readerTree.domain";
import { DevicePreferences } from "@/settings/settings.service.ts";
import { LiveUpdates, Reachability } from "@/sync/sync.service.ts";
import { watching } from "@/sync/watching.ts";
import { whileMounted } from "@/sync/while-mounted.ts";
import type { Book, LangInfo, RenditionInfo, TreeNode } from "@/types/content.domain";
import { spineKey } from "./catalog.domain.ts";
import { bookSlugOf } from "./location.domain.ts";
import { chapterUnavailable } from "./offline.domain.ts";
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
const readerCatalog = serviceAtom("reader catalog", ReaderCatalog);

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
const spines = storeAtom("book contents", Effect.map(ReaderCatalog, (s) => s.spines));

/** The page's fixed facts and gestures. */
export const readerPage = serviceAtom("reader page", ReaderPage);
export const pageResumes = storeAtom("page resumes", Effect.map(ReaderPage, (s) => s.resumes));

// State of other features, read from its owning Service: a Model cannot import
// another Model.
const uiLang = storeAtom("reader ui language", Effect.map(I18n, (s) => s.language));
const readingLayout = storeAtom(
  "reader layout",
  Effect.map(DevicePreferences, (s) => s.readingLayout),
);
const transport = storeAtom("reader transport", Effect.map(Playback, (s) => s.transport));
const spokenLine = storeAtom("reader spoken line", Effect.map(Playback, (s) => s.readAlong));
const shelfProgress = storeAtom("widget progress", Effect.map(Shelf, (s) => s.progress));
const downloadedText = storeAtom(
  "downloaded chapters",
  Effect.map(Reachability, (s) => s.downloadedText),
);
const engine = serviceAtom("reader engine", Effect.map(Playback, (s) => s.commands));

/** The chapter loaded in the engine. */
export const nowPlaying = Atom.make((get) => get(transport).nowPlaying);

/** The chapter shown, or null on the shelf. */
export const openPath = Atom.make((get) => get(readerLocation).path);
// Separate from the location, which also changes with every chapter.
const shownLang = Atom.make((get) => get(readerLocation).lang);
const shownRendition = Atom.make((get) => get(readerLocation).rendition);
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
const displayedPath = Atom.make((get) => get(readerChapter).owner?.path ?? null);
export const readingAloud = Atom.make((get) => narrates(get(nowPlaying), get(displayedPath)));

/** What the in-place highlight follows besides the clock. */
export const narration = Atom.make((get) => ({
  page: get(readerChapter).published?.hash,
  rate: get(transport).loading || get(transport).buffering ? 0 : get(transport).rate,
  path: get(displayedPath),
  nowPlaying: get(nowPlaying),
  playing: get(transport).playing,
  engineIdx: get(spokenLine).currentIdx,
}));

/** The open chapter as the engine loads it, with the book's order as queue. */
const openNarration: Atom.Atom<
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

/** Name the window after what is being read: it shows in the browser tab,
 *  history, and the iOS app switcher, where a raw `<slug>/<file>.md` path means
 *  nothing. */
export const windowTitle = Atom.make((get) => {
  if (get(openPath) === null) return "LiveView";
  const chapter = get(openChapterLabel);
  const book = get(openBookLabel);
  return chapter && chapter !== book ? `${chapter} · ${book}` : chapter || book || "LiveView";
});

/** A book's contents, refreshed while observed. Starts as `initial`. */
function refreshedContents(
  initial: TreeNode[],
  slug: string,
  rendition: string,
): Atom.Atom<TreeNode[]> {
  const refreshed = persistent(AppRuntime.atom(
    trackedStream(
      "refresh book contents",
      Stream.unwrap(Effect.map(OfflineAudio, (s) => s.contents(initial, slug, rendition))),
      true,
    ),
  ));
  return Atom.make((get) => AsyncResult.getOrElse(get(refreshed), () => initial));
}
const refreshingContents = Atom.make((get) => {
  const slug = get(openSlug);
  const initial = get(openContents);
  return slug === null ? openContents : refreshedContents(initial, slug, get(shownRendition));
});
/** The open book's contents, refreshed while it is read: synthesis updates its
 *  audio, and feeds the downloader even while the contents drawer is shut. */
export const contentsTree: Atom.Atom<TreeNode[]> = Atom.make((get) => get(get(refreshingContents)));

const voicePreferenceOf = (slug: string | null, rendition: string, lang: string) =>
  storeAtom(
    "voice preference",
    Effect.map(OfflineAudio, (s) => s.voicePreference(slug ?? undefined, rendition, lang)),
  );
const voicePreference = Atom.make((get) =>
  voicePreferenceOf(get(openSlug), get(shownRendition), get(shownLang))
);

/** The chapter loaded in the engine, if it belongs to the open edition. Its own
 *  voice and chapter then lead that chapter's audio lines. */
export const loadedHere = Atom.make((get) => {
  const playing = get(nowPlaying);
  return playing !== null && playing.bookSlug === get(openSlug) &&
      playing.rendition === get(shownRendition) && playing.lang === get(shownLang)
    ? playing
    : null;
});

/** The audio of every chapter of the open book that has some. */
export const chapterAudio = Atom.make((get) => {
  const loaded = get(loadedHere);
  return contentsAudio(
    get(contentsTree),
    get(shownLang),
    get(get(voicePreference)),
    loaded?.voice,
    loaded?.chapterPath,
  );
});

const bookAudio = Atom.family((slug: string) =>
  storeAtom("open book audio", Effect.map(BookNarration, (s) => s.audio(slug)))
);
/** Whether the server makes the audio of the open edition, and how far it is.
 *  Reading it asks the server, so read it only where it is on screen. */
export const openBookAudio: Atom.Atom<BookAudioState | null> = Atom.make((get) => {
  const slug = get(openSlug);
  return slug === null
    ? null
    : bookAudioState(get(bookAudio(slug)), get(shownRendition), get(shownLang));
});
/** In its place while the contents are off screen. */
export const noBookAudio = Atom.make((): BookAudioState | null => null);

/** Offline: whether a chapter of the open book is not on this device. Undefined
 *  while every chapter opens. */
export const unavailableChapters = Atom.make((get) => {
  const edition = { lang: get(shownLang), rendition: get(shownRendition) };
  return chapterUnavailable(get(downloadedText), edition, get(openBook));
});

/** What to download of the open book, as text: synthesis polls may change
 *  unrelated voices or titles, and only a changed selection should replace the
 *  running preload and interrupt its bounded inspection. */
const openBookPlan = Atom.make((get) => {
  const loaded = get(loadedHere);
  const focus = loaded && get(transport).playing ? loaded.chapterPath : get(openPath);
  return JSON.stringify(bookAudioPlan(contentsSpine(get(contentsTree)), get(chapterAudio), focus));
});

/** Downloads the open book's audio, nearest to the listener first. Mount once.
 *  It passes on the state of a download that may never end, so it is persistent
 *  as well: a live Construct frame would otherwise wait for it. */
export const openBookPreload = persistent(
  Atom.make((get) => get(preload(get(openBookPlan)))),
);
// A replaced plan stops at once, so that returning to it soon starts it again:
// the downloader follows the plan that was started last.
const preload = Atom.family((plan: string) =>
  persistent(Atom.setIdleTTL(
    AppRuntime.atom(
      tracked(
        "preload book audio",
        Effect.flatMap(OfflineAudio, (s) => s.preload(JSON.parse(plan) as BookAudioPlan)),
        true,
      ),
    ),
    0,
  ))
);

/** Reads the open TEXT chapter aloud: hands the engine this chapter on the `text`
 *  rendition (units-driven synthesis on the server) with the text spine as its
 *  queue, so the in-place highlight follows the spoken sentence in the rich
 *  reader. One tap starts speaking, and the view stays. A plain function, for
 *  the reason given at `playbackCommands`. */
export const readAloud = Atom.make((get) => {
  const { playChapter } = get(engine);
  const { registry } = get;
  return () => {
    const open = registry.get(openNarration);
    if (open) playChapter({ ...open.chapter, rendition: "text" }, open.queue, true);
  };
});

/** Opens whatever is playing, in its own mode: the audiobook page for an audio
 *  rendition, or the text chapter for a read-aloud. */
export const goToPlaying = Atom.make((get) => {
  const { openAudiobook, openFile } = get(readerNavigation);
  const { registry } = get;
  return () => {
    const playing = registry.get(nowPlaying);
    if (!playing) return;
    const { bookSlug, chapterPath, lang, rendition } = playing;
    if (rendition === "audio") openAudiobook(bookSlug, chapterPath, "playing");
    else openFile(chapterPath, lang, rendition, "playing");
  };
});

/** A chapter is loaded that is not the one on screen. */
export const playingElsewhere = Atom.make((get) => {
  const playing = get(nowPlaying);
  return playing !== null &&
    (playing.chapterPath !== get(openPath) || playing.rendition !== get(shownRendition));
});

/** Refreshes the shelf when the server deploys. Mount once. */
export const watchDeploys = whileMounted(
  "watch for deploys",
  Effect.map(ReaderCatalog, (s) => s.watchDeploys),
);

/** Shows chapters and contents as the server pushes them. Mount once: a page
 *  owns exactly one live connection, whatever is being read. */
export const liveReading = whileMounted(
  "follow live updates",
  Effect.gen(function* () {
    const { open } = yield* LiveUpdates;
    const { applyLive, location } = yield* ReaderNavigation;
    const { applyTree } = yield* ReaderCatalog;
    return watching(() =>
      open({
        onContentUpdate: applyLive,
        onTreeUpdate: (forest) => {
          const { path } = location.get();
          applyTree(forest, path === null ? null : bookSlugOf(path));
        },
      })
    );
  }),
);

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
    Atom.make((get) => ({ books: get(books), progress: get(shelfProgress) })),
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
