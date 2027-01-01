import { Context, Data, type Effect, type Scope } from "effect";
import type { ReadableStore, Store } from "@/_store/store.domain.ts";
import type { ExcalidrawData } from "@/components/viewers/excalidraw.domain.ts";
import type { Typeset } from "@/components/viewers/latex.domain.ts";
import type {
  Book,
  BookProgress,
  FileType,
  ProgressEntry,
  TreeNode,
} from "@/types/content.domain";
import type { Watch } from "@/sync/watching.ts";
import type { ArticleInput, Embed, Figure } from "./article.domain.ts";
import type { ChapterState } from "./chapter.domain.ts";
import type { PaneInput } from "./contents.domain.ts";
import type { Attach } from "./dom-host.ts";
import type { NavSource } from "./history.domain.ts";
import type { ReaderLocation } from "./location.domain.ts";
import type { Notice } from "./notice.domain.ts";
import type { NarrationFrame } from "./readAlong.domain.ts";
import type { KeyPress } from "./shortcuts.domain.ts";

/** A rendering library could not be loaded; the source is shown instead. */
export class RendererUnavailable extends Data.TaggedError("RendererUnavailable")<{
  readonly cause: unknown;
}> {}

/** The file of an open chapter could not be fetched. */
export class FileUnavailable extends Data.TaggedError("FileUnavailable")<{
  readonly cause: unknown;
}> {}

export interface OpenFile {
  readonly url: string;
  /** Fetched by this page, and therefore of its origin: a document in it must be
   *  kept apart from the reader. */
  readonly blob: boolean;
}

/** The books, their contents trees and the latest reading positions. */
export class ReaderCatalog extends Context.Service<ReaderCatalog, {
  readonly books: ReadableStore<Book[]>;
  /** The list of books was read, from this device or the server: an empty one is
   *  then an empty library, and not one that is still on its way. */
  readonly loaded: ReadableStore<boolean>;
  /** The shelf's two whole-library forests. Shelf progress meters index text
   *  rows against the first and `.spoken.md` rows against the second (the text
   *  spine omits spoken chapters). */
  readonly textForest: ReadableStore<TreeNode[]>;
  readonly audioForest: ReadableStore<TreeNode[]>;
  /** Per-book contents spines by `spineKey`. A keyed entry is never wrong for
   *  its key, so late loads cannot clobber another book or rendition. */
  readonly spines: ReadableStore<Readonly<Record<string, TreeNode[]>>>;
  /** Latest-read chapter per book (newest first). */
  readonly recent: ReadableStore<readonly ProgressEntry[]>;
  /** Load a book's spine, cache-first, and keep it. */
  readonly loadSpine: (slug: string, rendition: string) => Promise<TreeNode[]>;
  readonly putSpine: (slug: string, rendition: string, nodes: TreeNode[]) => void;
  /** First load of the app. */
  readonly load: () => Promise<void>;
  /** Refresh the shelf to a NEW deploy. */
  readonly refresh: () => Promise<void>;
  readonly refreshRecent: () => Promise<void>;
  /** The server broadcast a new text forest; `openSlug` is the open book. */
  readonly applyTree: (forest: TreeNode[], openSlug: string | null) => void;
  /** Refresh whenever the server's content turns out to be newer. */
  readonly watchDeploys: Watch;
}>()("liveview/ReaderCatalog") {}

/** Where the reader is, the chapter it shows, and every way to move. */
export class ReaderNavigation extends Context.Service<ReaderNavigation, {
  readonly location: ReadableStore<ReaderLocation>;
  readonly chapter: ReadableStore<ChapterState>;
  /** Open a file in a given edition and rendition. */
  readonly openFile: (path: string, lang: string, rendition: string, source: NavSource) => void;
  /** Open a chapter of the current edition and rendition, at the section with
   *  the id `section` if it has one, else where it was left. */
  readonly openChapter: (path: string, source: NavSource, section?: string) => void;
  /** Load the shown chapter again after a failure. */
  readonly retry: () => void;
  /** Open a book, in the rendition last used for it unless one is given. */
  readonly enterBook: (slug: string, rendition?: string, source?: NavSource) => void;
  readonly openAudiobook: (slug: string, path: string | undefined, source: NavSource) => void;
  readonly backToLanding: () => void;
  readonly switchLang: (lang: string) => void;
  readonly switchRendition: (rendition: string) => void;
  /** Move the audiobook page to the chapter playback advanced to. */
  readonly followAudioChapter: (path: string) => void;
  /** The server pushed new content for a chapter. */
  readonly applyLive: (path: string, lang: string, fileType: FileType, content: string) => void;
  /** Follow the browser's history, and restore the URL or the last reading
   *  location once the books are known. Returns the stop. */
  readonly start: (env: { readonly uiLanguage: () => string }) => () => void;
}>()("liveview/ReaderNavigation") {}

/** The enriched DOM of the open chapter, mounted through ref callbacks. */
export class Article extends Context.Service<Article, {
  /** Attach to the scroller around the rendered `.markdown-body`. */
  readonly mount: (input: ArticleInput) => Attach<HTMLElement>;
  /** Attach to the reading-progress bar over the scroller. */
  readonly mountProgress: Attach<HTMLElement>;
  readonly mountDocument: Attach<HTMLElement>;
  /** The mounted scroller, for controls that follow or move it. */
  readonly scroller: { readonly current: HTMLElement | null };
  readonly embeds: ReadableStore<readonly Embed[]>;
  readonly figures: ReadableStore<readonly Figure[]>;
  /** Which figure the lightbox shows, or null while it is closed. */
  readonly openFigure: Store<number | null>;
}>()("liveview/Article") {}

/** The spoken sentence, highlighted in place in the open chapter. */
export class ReadAlong extends Context.Service<ReadAlong, {
  /** Auto-scroll is currently keeping the spoken line in view. */
  readonly following: ReadableStore<boolean>;
  /** On→off lets the reader wander; off→on re-centres and sticks. */
  readonly toggleFollow: () => void;
  /** Bring the highlight up to `frame`. */
  readonly narrate: (frame: NarrationFrame) => void;
  /** Start on a newly mounted article scroller; returns the unmount. */
  readonly attach: (scroller: HTMLElement) => () => void;
}>()("liveview/ReadAlong") {}

export interface ContentsPane {
  readonly expanded: ReadableStore<ReadonlySet<string>>;
  /** Attach to the scroller around the rows. */
  readonly mount: (input: PaneInput) => Attach<HTMLElement>;
  readonly toggle: (path: string) => void;
  /** Open every folder, or close them all when all are open. */
  readonly toggleAll: () => void;
  /** Open the folders around the focused chapter and centre it. */
  readonly reveal: () => void;
}

/** The contents list on screen: its open folders and its scroller. */
export class Contents extends Context.Service<Contents, {
  /** One per mounted list. */
  readonly open: () => ContentsPane;
}>()("liveview/Contents") {}

/** The page around the reader. */
export class ReaderPage extends Context.Service<ReaderPage, {
  readonly setTitle: (title: string) => void;
  /** App-wide font size, as a factor of the browser's. */
  readonly setFontScale: (scale: number) => void;
  /** Keep the home-screen widget's offline snapshot aligned with the shelf. */
  readonly publishWidget: (
    books: readonly Book[],
    progress: Record<string, BookProgress>,
  ) => void;
  /** The primary pointer is a finger. */
  readonly coarsePointer: boolean;
  /** Apple keyboards use ⌘ where others use Ctrl. */
  readonly appleKeyboard: boolean;
  /** Listen to key presses outside text fields while a keyboard and mouse are
   *  attached; `handle` returns whether it used the press. */
  readonly listenKeys: (handle: (press: KeyPress) => boolean) => () => void;
  /** Counts returns to the foreground; charts redraw on each. */
  readonly resumes: ReadableStore<number>;
  /** Attach to the strip over the iOS status bar: a tap scrolls to the top. */
  readonly statusBarTap: Attach<HTMLElement>;
  readonly scrollReaderBottom: () => void;
  readonly start: () => () => void;
}>()("liveview/ReaderPage") {}

/** The scroll position of every chapter, kept on the server. */
export class ReadingPositions extends Context.Service<ReadingPositions, {
  /** Fetch ALL of a book's saved positions (newest first) into the cache, for
   *  rendition-aware resume: text + audio chapters share one per-book progress
   *  table, so resuming a rendition must pick the newest row whose path is in
   *  THAT rendition's spine — not the globally-newest (which may be the other
   *  rendition). Answers from the local copy; `restoring` names a chapter whose
   *  scroll position depends on the answer: the server is asked, and without a
   *  position written on this device it gets a moment to answer first. */
  readonly loadBook: (slug: string, restoring?: string) => Promise<ProgressEntry[]>;
  /** Fetch the latest-read chapter of every book (newest first), for the
   *  landing "continue reading" indicators. */
  readonly loadRecent: () => Promise<ProgressEntry[]>;
  /** Cached scroll ratio for a doc path, or undefined if none. */
  readonly savedScroll: (path: string) => number | undefined;
  /** Told when the server's row changes the position of a chapter. */
  readonly watchPosition: (path: string, onArrive: () => void) => () => void;
  /** Record a doc's scroll ratio; persists to the backend, debounced per path. */
  readonly save: (path: string, scroll: number) => void;
  /** Flush pending writes whenever the page may be going away. */
  readonly start: () => () => void;
}>()("liveview/ReadingPositions") {}

/** The transient message over the reader, or null. */
export class Notices extends Context.Service<Notices, {
  readonly current: Store<Notice | null>;
}>()("liveview/Notices") {}

/** The libraries behind the document viewers. */
export class DocumentRenderers extends Context.Service<DocumentRenderers, {
  /** An address that an element can load the file from. */
  readonly openFile: (path: string) => Effect.Effect<OpenFile, FileUnavailable, Scope.Scope>;
  readonly typesetter: Effect.Effect<Typeset, RendererUnavailable>;
  /** Colours the element showing `source` that it is attached to. */
  readonly highlightCode: (source: string) => Attach<HTMLElement>;
  readonly drawing: (data: ExcalidrawData, dark: boolean) => Attach<HTMLElement> | null;
}>()("liveview/DocumentRenderers") {}

export type ReaderServices =
  | Article
  | Contents
  | DocumentRenderers
  | Notices
  | ReadAlong
  | ReaderCatalog
  | ReaderNavigation
  | ReaderPage
  | ReadingPositions;
