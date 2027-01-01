import { composeFixtures, mergeFixtures, valueFixture } from "@construct/core";
import { Effect, Stream } from "effect";
import { memoryStore } from "@/_store/store.domain.ts";
import type { BookAudio } from "@/audio/book-audio.domain.ts";
import type { NowPlaying } from "@/audio/playback.domain.ts";
import type { ChapterVoices, VoiceChoice } from "@/audio/voice-model.domain.ts";
import type { PlaybackTransport } from "@/playback/playback.domain.ts";
import { BookNarration, OfflineAudio, Playback } from "@/playback/playback.service.ts";
import { DEFAULT_READING_LAYOUT } from "@/settings/settings.domain.ts";
import { DevicePreferences } from "@/settings/settings.service.ts";
import { Reachability } from "@/sync/sync.service.ts";
import type { NetworkClass } from "@/sync/downloads.domain.ts";
import type { Book, FileType, TreeNode } from "@/types/content.domain";
import type { ThemeMode, ThemeVariant } from "@/types/settings.domain";
import { spineKey } from "./catalog.domain.ts";
import { type ChapterState, NO_CHAPTER } from "./chapter.domain.ts";
import { allExpanded, folderPaths } from "./contents.domain.ts";
import type { Notice } from "./notice.domain.ts";
import {
  Article,
  Contents,
  DocumentRenderers,
  Notices,
  ReadAlong,
  ReaderCatalog,
  ReaderNavigation,
  ReaderPage,
  ReadingPositions,
  RendererUnavailable,
} from "./reader.service.ts";

const inert = (): undefined => undefined;

// ---- the book ----

const SLUG = "field-guide";

const book: Book = {
  label: "Field Guide",
  slug: SLUG,
  cover: false,
  backdrop: false,
  default_rendition: "text",
  renditions: [{
    kind: "text",
    label: "Read",
    default_lang: "en",
    langs: [{ lang: "en", label: "English" }, { lang: "zh", label: "中文" }],
  }],
  default_lang: "en",
  langs: [{ lang: "en", label: "English" }, { lang: "zh", label: "中文" }],
  manifest: true,
  created_at: Date.UTC(2026, 0, 5),
  updated_at: Date.UTC(2026, 2, 9),
};

const voiced = (
  status: VoiceChoice["status"],
  seconds?: number,
): Record<string, ChapterVoices> => ({
  en: {
    id: "en",
    default_voice: "narrator",
    voices: [{
      id: "narrator",
      label: "Narrator",
      status,
      audio_hash: null,
      marks_hash: null,
      bytes: null,
      ...(seconds === undefined ? {} : { seconds }),
    }],
  },
});

const file = (name: string, title: string, audio?: TreeNode["audio"]): TreeNode => ({
  name: title,
  path: `${SLUG}/${name}`,
  is_dir: false,
  children: [],
  ...(audio ? { audio } : {}),
});
const folder = (name: string, title: string, children: TreeNode[]): TreeNode => ({
  name: title,
  path: `${SLUG}/${name}`,
  is_dir: true,
  children,
});

const OPEN = `${SLUG}/shore/tides.md`;

/** A short book with one folder and every state a chapter's audio can be in. */
export const SHORT_CONTENTS: TreeNode[] = [
  file("README.md", "Before you go"),
  folder("shore", "The shore", [
    file("shore/tides.md", "Reading the tides", voiced("ready", 754)),
    file("shore/birds.md", "Wading birds", voiced("running")),
    file("shore/shells.md", "Shells", voiced("queued")),
  ]),
  folder("hills", "The hills", [
    file("hills/heather.md", "Heather", voiced("failed")),
    file("hills/weather.md", "Weather above the tree line", voiced("available")),
  ]),
];

const LONG_TITLE = "A chapter title that goes on well past the width of the contents pane ";
/** 1 200 chapters in 40 folders, some with titles that wrap over many lines. */
const HUGE_CONTENTS: TreeNode[] = Array.from({ length: 40 }, (_, part) =>
  folder(`part-${part}`, `Part ${part + 1}`,
    Array.from({ length: 30 }, (_, i) =>
      file(
        `part-${part}/${i}.md`,
        i % 10 === 9 ? LONG_TITLE.repeat(3).trim() : `Chapter ${part + 1}.${i + 1}`,
        voiced("ready", 60 * (i + 1)),
      ))));

/** The same book with an audiobook beside the text. */
const narratedBook: Book = {
  ...book,
  renditions: [...book.renditions, {
    kind: "audio",
    label: "Listen",
    default_lang: "en",
    langs: [{ lang: "en", label: "English" }],
  }],
};

const catalog = (contents: TreeNode[], books: Book[] = [book]) =>
  valueFixture(ReaderCatalog, {
    books: memoryStore(books),
    textForest: memoryStore<TreeNode[]>([]),
    loaded: memoryStore(true),
    audioForest: memoryStore<TreeNode[]>([]),
    spines: memoryStore<Readonly<Record<string, TreeNode[]>>>({
      ...Object.fromEntries(["text", "audio"].map((rendition) => [
        spineKey(SLUG, rendition),
        [{ name: book.label, path: SLUG, is_dir: true, children: contents }],
      ])),
    }),
    recent: memoryStore([]),
    loadSpine: () => Promise.resolve([]),
    putSpine: inert,
    load: () => Promise.resolve(),
    refresh: () => Promise.resolve(),
    refreshRecent: () => Promise.resolve(),
    applyTree: inert,
    watchDeploys: Effect.void,
  });

// ---- the open chapter ----

const showing = (
  chapter: Partial<ChapterState>,
  path: string | null = OPEN,
  rendition = "text",
) =>
  valueFixture(ReaderNavigation, {
    location: memoryStore({ path, lang: "en", rendition }),
    chapter: memoryStore<ChapterState>({ ...NO_CHAPTER, owner: path ? { path, lang: "en", rendition } : undefined, ...chapter }),
    openFile: inert,
    openChapter: inert,
    retry: inert,
    enterBook: inert,
    openAudiobook: inert,
    backToLanding: inert,
    switchLang: inert,
    switchRendition: inert,
    followAudioChapter: inert,
    applyLive: inert,
    start: () => inert,
  });

const CHAPTER = `<h1 data-sourcepos="1:1-1:19">Reading the tides</h1>
<p data-sourcepos="3:1-3:80">Two highs and two lows make up most days. The <strong>range</strong> between them follows the moon.</p>
<h2 data-sourcepos="5:1-5:14">Before you walk</h2>
<ul data-sourcepos="7:1-9:20"><li>Find the turn of the tide.</li><li>Halve the time you think you have.</li><li>Tell someone where you are.</li></ul>
<blockquote data-sourcepos="11:1-11:30"><p>The sea does not wait.</p></blockquote>
<pre data-sourcepos="13:1-15:3" lang="text"><code class="language-text">06:12  high  4.8 m
12:31  low   0.9 m
</code></pre>
<table data-sourcepos="17:1-19:20"><thead><tr><th>Moon</th><th>Range</th></tr></thead><tbody><tr><td>New, full</td><td>Spring</td></tr><tr><td>Quarters</td><td>Neap</td></tr></tbody></table>`;

const renderers = (typesetter: typeof DocumentRenderers.Service["typesetter"]) =>
  valueFixture(DocumentRenderers, {
    openFile: (path) =>
      Effect.succeed({ blob: false, url: path.endsWith(".html")
        ? `data:text/html,${encodeURIComponent("<h1>Tide table</h1><p>An embedded page.</p>")}`
        : path.endsWith(".svg")
        ? `data:image/svg+xml,${
          encodeURIComponent(
            '<svg xmlns="http://www.w3.org/2000/svg" width="640" height="400"><rect width="640" height="400" fill="#7aa5b8"/><circle cx="320" cy="200" r="90" fill="#f2e3b3"/></svg>',
          )
        }`
        : "about:blank" }),
    typesetter,
    highlightCode: () => inert,
    // Stands for the library's output: one element that fills its host.
    drawing: ({ elements }) =>
      elements === undefined ? null : (host) => {
        if (host) host.textContent = `Drawing with ${elements.length} elements`;
      },
  });
const DrawnFormulas = renderers(Effect.succeed((tex, display) =>
  display ? `<div role="math">${tex}</div>` : `<span role="math">${tex}</span>`
));
const NoTypesetter = renderers(Effect.fail(new RendererUnavailable({ cause: "offline" })));

// The service that draws into the article is replaced by one that draws nothing,
// so these scenes show the server's HTML as React renders it.
const PlainArticle = valueFixture(Article, {
  mount: () => inert,
  mountProgress: inert,
  mountDocument: inert,
  scroller: { current: null },
  embeds: memoryStore([]),
  figures: memoryStore([]),
  openFigure: memoryStore<number | null>(null),
});

const Following = valueFixture(ReadAlong, {
  following: memoryStore(true),
  toggleFollow: inert,
  narrate: inert,
  attach: () => inert,
});

// ---- the page, the device and the player ----

const page = (appleKeyboard: boolean, asksForHelp = true) =>
  valueFixture(ReaderPage, {
    setTitle: inert,
    setFontScale: inert,
    publishWidget: inert,
    coarsePointer: false,
    appleKeyboard,
    // Presses "?" once, so the cheat-sheet is open as soon as it is mounted.
    listenKeys: (handle) => {
      if (asksForHelp) handle({ key: "?", code: "Slash", metaKey: false, ctrlKey: false, altKey: false, shiftKey: true });
      return inert;
    },
    resumes: memoryStore(0),
    statusBarTap: inert,
    scrollReaderBottom: inert,
    start: () => inert,
  });

const Device = valueFixture(DevicePreferences, {
  readingLayout: memoryStore(DEFAULT_READING_LAYOUT),
  readingFont: memoryStore("inter"),
  themeVariant: memoryStore<ThemeVariant>("classic"),
  themeMode: memoryStore<ThemeMode>("auto"),
  contentsCollapsed: memoryStore(false),
  systemDark: memoryStore(false),
});

const SILENT: PlaybackTransport = {
  voices: [],
  voiceBusy: false,
  voiceError: null,
  nowPlaying: null,
  playing: false,
  buffering: false,
  loading: false,
  error: null,
  rate: 1,
  canPrev: false,
  canNext: false,
  queue: [],
  queueIndex: -1,
  sleepMinutes: 0,
  sleepRemainingMin: 0,
  syncNotice: null,
};
const player = (transport: Partial<PlaybackTransport>) =>
  valueFixture(Playback, {
    transport: memoryStore({ ...SILENT, ...transport }),
    readAlong: memoryStore({ sentences: [], transcriptUnavailable: false, currentIdx: -1 }),
    preparation: memoryStore(null),
    clock: memoryStore({ currentTime: 95, duration: 754, currentProgress: 0.4 }),
    commands: {
      chooseVoice: inert,
      replaySentence: inert,
      playChapter: inert,
      togglePlay: inert,
      seek: inert,
      skip: inert,
      seekToSentence: inert,
      goToChapter: inert,
      setSleepTimer: inert,
      setRate: inert,
      nextChapter: inert,
      prevChapter: inert,
      stop: inert,
    },
  });
const loaded: NowPlaying = {
  bookSlug: SLUG,
  bookLabel: book.label,
  cover: false,
  chapterPath: OPEN,
  chapterLabel: "Reading the tides",
  lang: "en",
  rendition: "text",
  voice: "narrator",
};

// ---- the contents list ----

/** Rows that really open and close; nothing scrolls. */
const OpenableContents = (contents: TreeNode[]) =>
  valueFixture(Contents, {
    open: () => {
      const expanded = memoryStore<ReadonlySet<string>>(new Set(folderPaths(contents).slice(0, 1)));
      return {
        expanded,
        mount: () => inert,
        toggle: (path) =>
          expanded.set((prev) => {
            const next = new Set(prev);
            if (!next.delete(path)) next.add(path);
            return next;
          }),
        toggleAll: () =>
          expanded.set((prev) =>
            new Set(allExpanded(contents, prev) ? [] : folderPaths(contents))
          ),
        reveal: inert,
      };
    },
  });

/** This device keeps no audio, so the contents show only what the server has. */
const NoAudioFiles = valueFixture(OfflineAudio, {
  available: false,
  cacheStates: memoryStore(new Map()),
  contents: () => Stream.never,
  voicePreference: () => memoryStore(null),
  retryFailed: Effect.void,
  allowMobileData: () => Effect.void,
  preload: () => Effect.never,
  syncLibrary: Effect.never,
});
/** The server's audio for the open book; null is a server without the switch. */
const narrating = (audio: BookAudio | null) =>
  valueFixture(BookNarration, { audio: () => memoryStore(audio), request: () => Effect.void });
/** `downloaded` is the text on this device while offline; null is online. */
const reaching = (downloaded: ReadonlySet<string> | null) =>
  valueFixture(Reachability, {
    offline: memoryStore(downloaded !== null),
    network: memoryStore<NetworkClass>(downloaded ? "none" : "wifi"),
    downloadedText: memoryStore(downloaded),
  });

const contentsOf = (
  contents: TreeNode[],
  transport: Partial<PlaybackTransport> = {},
  downloaded: ReadonlySet<string> | null = null,
) =>
  composeFixtures([
    catalog(contents),
    showing({ content: CHAPTER }),
    OpenableContents(contents),
    player(transport),
    NoAudioFiles,
    narrating(null),
    reaching(downloaded),
  ]);

/** Every state a chapter's audio can be in; nothing plays. */
export const ShortContents = contentsOf(SHORT_CONTENTS);
/** The open chapter is being read aloud: its row counts along. */
export const PlayingContents = contentsOf(SHORT_CONTENTS, { nowPlaying: loaded, playing: true });
/** The server is away, and the chapters of "The hills" were never downloaded. */
export const OfflineContents = contentsOf(
  SHORT_CONTENTS,
  {},
  new Set(["README.md", "shore/tides.md", "shore/birds.md", "shore/shells.md"]
    .map((name) => `${SLUG}/text/en/${name}`)),
);
const switched = (on: boolean, counts: Partial<BookAudio["editions"][string]>, waiting = false) =>
  mergeFixtures(
    ShortContents,
    narrating({
      on,
      waiting,
      editions: { "text/en": { total: 45, done: 0, working: 0, failed: 0, ...counts } },
    }),
  );
export const AudioOff = switched(false, {});
export const AudioRequested = switched(true, {}, true);
export const AudioInTheMaking = switched(true, { done: 3, working: 42 });
export const AudioNotMade = switched(true, { done: 43, failed: 2 });
export const EmptyContents = contentsOf([]);
export const HugeContents = contentsOf(HUGE_CONTENTS);

// ---- the content area ----

const reading = (
  chapter: Partial<ChapterState>,
  { path = OPEN, typesetting = DrawnFormulas }: {
    readonly path?: string | null;
    readonly typesetting?: typeof DrawnFormulas;
  } = {},
) =>
  composeFixtures([
    catalog(SHORT_CONTENTS),
    showing(chapter, path),
    PlainArticle,
    Following,
    page(true),
    Device,
    player({}),
    typesetting,
  ]);

/** An ordinary chapter with chapters on both sides of it. */
export const OpenChapter = reading({ content: CHAPTER });
export const EmptyChapter = reading({ content: "" });
/** 400 sections, with a word and a code line wider than any screen. */
export const HugeChapter = reading({
  content: CHAPTER + Array.from({ length: 400 }, (_, i) =>
    `<h2>Section ${i + 1}</h2><p>${"The tide table repeats, and so does the walk. ".repeat(12)}</p>`
  ).join("") + `<p>${"unbroken".repeat(60)}</p><pre><code>${"wide ".repeat(120)}</code></pre>`,
});
export const LoadingChapter = reading({ content: null });
export const LegacyChapter = reading({ content: "<h1>Navigation</h1><p>Take the eastern passage.</p>" });
export const IncompleteChapter = reading({
  content: "<h1>Navigation</h1><p>The previous edition remains available during an update.</p>",
});
export const StaticChapter = reading({
  published: { hash: "example", lang: "en", outline: [] },
  content: '<h1>Water levels</h1><figure data-component="chart@1"><figcaption>Water level at noon</figcaption><table><tbody><tr><th>Monday</th><td>2 m</td></tr><tr><th>Tuesday</th><td>3 m</td></tr></tbody></table></figure>',
});
export const NothingOpen = reading({}, { path: null });
export const ChapterOffline = reading({ error: "offline" });
export const ChapterFailed = reading({ error: "failed" });
export const ChapterUnreadable = reading({ error: "unreadable" });

const document = (
  fileType: FileType,
  content: string,
  options?: Parameters<typeof reading>[1],
) => reading({ fileType, content }, options);

const CSV = "Station,High,Low\nNorth Pier,4.8,0.9\n\"Quay, old\",4.6,1.1";
export const CsvDocument = document("csv", CSV);
export const EmptyCsv = document("csv", "");
export const HugeCsv = document("csv", [
  Array.from({ length: 24 }, (_, i) => `Column ${i + 1}`).join(","),
  ...Array.from({ length: 800 }, (_, row) =>
    Array.from({ length: 24 }, (_, i) => (row * 31 + i * 7) % 997).join(",")),
].join("\n"));

export const JsonDocument = document("json", '{"station":"North Pier","tides":[4.8,0.9]}');
export const EmptyJson = document("json", "");
export const HugeJson = document("json", JSON.stringify(
  Array.from({ length: 2000 }, (_, i) => ({ id: i, station: `Station ${i}`, high: i % 7 })),
));
/** Not JSON: shown as written. */
export const BrokenJson = document("json", '{"station": "North Pier",');

const TEX = "\\section{Tides} The \\textbf{range} is \\(h = a + b\\). \\[ T = 12.42 \\]";
export const LatexDocument = document("latex", TEX);
export const EmptyLatex = document("latex", "");
export const HugeLatex = document("latex", TEX.repeat(300));
/** The typesetting library did not load: the source is shown. */
export const LatexWithoutTypesetter = document("latex", TEX, { typesetting: NoTypesetter });

export const TypstDocument = document("typst", "= Tides\nThe *range* follows the moon.");
export const EmptyTypst = document("typst", "");
export const HugeTypst = document("typst", "= Section\nThe *range* follows the moon.\n".repeat(1500));

export const ExcalidrawDocument = document("excalidraw", '{"elements":[{"id":"a"},{"id":"b"}]}');
export const EmptyExcalidraw = document("excalidraw", "{}");
export const BrokenExcalidraw = document("excalidraw", "{");

export const ImageDocument = document("image", "", { path: `${SLUG}/map.svg` });
export const HtmlDocument = document("html", "<h1>Tide table</h1>", { path: `${SLUG}/table.html` });
export const PdfDocument = document("pdf", "", { path: `${SLUG}/table.pdf` });
export const UnknownDocument = document("unknown", "", { path: `${SLUG}/data.bin` });

// ---- Interactive View ----

const interactive = (rows: number, charts: number): string =>
  JSON.stringify({
    interactiveView: 1,
    data: {
      tides: {
        columns: { hour: "integer", height: "number", station: "string" },
        values: Array.from({ length: rows }, (_, i) => ({
          hour: i,
          height: Math.round((3 + 2 * Math.sin(i / 2)) * 100) / 100,
          station: ["North", "South", "East"][i % 3],
        })),
      },
      calm: { derived: "filter(tides, height <= limit)" },
    },
    signals: {
      limit: { type: "number", init: 4, widget: { type: "slider", min: 1, max: 5, step: 0.5, label: "Limit" } },
      boats: { type: "integer", init: 2, widget: { type: "stepper", min: 0, max: 9, label: "Boats" } },
      crew: { derived: "boats * 3", type: "integer" },
    },
    view: [
      { block: "section", md: "## Safe hours\n\nMove the **limit** to choose how high the water may stand." },
      { block: "columns", children: [{ block: "input", signal: "limit" }, { block: "input", signal: "boats" }] },
      {
        block: "metricGroup",
        items: [{ label: "Limit", value: "{{limit}} m" }, { label: "Crew", value: "{{crew}}" }],
      },
      ...Array.from({ length: charts }, (_, i) => ({
        block: "chart",
        data: "calm",
        title: `Water height ${i + 1}`,
        mark: { chart: i % 2 ? "bar" : "line", x: { column: "hour" }, y: [{ column: "height" }] },
        overlays: [{ overlay: "hLine", value: "limit", label: "Limit" }],
      })),
      { block: "callout", kind: "warning", md: "The wind can hold the water *in*." },
      { block: "table", data: "calm" },
    ],
  });
export const InteractiveDocument = document("interactive-view", interactive(24, 1));
export const EmptyInteractive = document("interactive-view", '{"interactiveView":1,"view":[]}');
export const HugeInteractive = document("interactive-view", interactive(600, 12));
export const BrokenInteractive = document("interactive-view", '{"interactiveView": 1,');
/** Written for a newer reader than this one. */
export const NewerInteractive = document("interactive-view", '{"interactiveView":99,"view":[]}');

// ---- the shortcuts cheat-sheet ----

const keyboard = (apple: boolean) =>
  composeFixtures([page(apple), showing({ content: CHAPTER }), player({})]);
export const AppleKeyboard = keyboard(true);
export const OtherKeyboard = keyboard(false);

// ---- the app bar ----

const bar = ({ from = narratedBook, chapter = {}, path = OPEN, rendition, transport = {} }: {
  readonly from?: Book;
  readonly chapter?: Partial<ChapterState>;
  readonly path?: string | null;
  readonly rendition?: string;
  readonly transport?: Partial<PlaybackTransport>;
}) =>
  composeFixtures([
    catalog(SHORT_CONTENTS, [from]),
    showing(chapter, path, rendition),
    page(true),
    player(transport),
  ]);

/** A text chapter of a book that is also an audiobook. */
export const TextWithAudiobook = bar({});
export const TextOnly = bar({ from: book });
export const ReadingAloud = bar({ transport: { nowPlaying: loaded, playing: true } });
export const AudiobookOpen = bar({ rendition: "audio" });
/** The chapter exists in English only. */
export const Untranslated = bar({ chapter: { untranslated: { requested: "zh", shown: "en" } } });
/** The spine did not load, so only the book has a name. */
export const UnknownChapter = bar({ path: `${SLUG}/lost.md` });
export const LongBarTitles = bar({
  from: { ...narratedBook, label: LONG_TITLE.repeat(2).trim() },
});

// ---- notices ----

const telling = (current: Notice | null) =>
  valueFixture(Notices, { current: memoryStore(current) });
export const NoNotice = telling(null);
export const PositionSynced = telling({ kind: "synced", text: "Continued from 12:34 on another device" });
export const DownloadsRemoved = telling({ kind: "downloadsRemoved" });
export const NoAudiobook = telling({ kind: "noAudiobook" });
export const LongNotice = telling({ kind: "synced", text: LONG_TITLE.repeat(4).trim() });

// ---- the whole reader, for scenes of the app ----

const screen = ({ path = OPEN, rendition, chapter = { content: CHAPTER }, contents = SHORT_CONTENTS, transport = {}, downloaded = null, current = null }: {
  readonly path?: string | null;
  readonly rendition?: string;
  readonly chapter?: Partial<ChapterState>;
  readonly contents?: TreeNode[];
  readonly transport?: Partial<PlaybackTransport>;
  readonly downloaded?: ReadonlySet<string> | null;
  readonly current?: Notice | null;
} = {}) =>
  composeFixtures([
    catalog(contents, [narratedBook]),
    showing(chapter, path, rendition),
    PlainArticle,
    Following,
    page(true, false),
    DrawnFormulas,
    OpenableContents(contents),
    telling(current),
    valueFixture(ReadingPositions, {
      loadBook: () => Promise.resolve([]),
      loadRecent: () => Promise.resolve([]),
      savedScroll: inert,
      watchPosition: () => inert,
      save: inert,
      start: () => inert,
    }),
    player(transport),
    NoAudioFiles,
    narrating(null),
    reaching(downloaded),
  ]);
export const OnShelf = screen({ path: null });
export const BookOpen = screen();
export const BookReadAloud = screen({ transport: { nowPlaying: loaded, playing: true } });
/** The audiobook page, with its transport loaded and paused. */
export const BookListening = screen({
  rendition: "audio",
  transport: { nowPlaying: { ...loaded, rendition: "audio" } },
});
/** On the shelf while the book plays on. */
export const PlayingOnShelf = screen({
  path: null,
  transport: { nowPlaying: loaded, playing: true },
});
/** The server is away and this chapter was never downloaded. */
export const BookOffline = screen({ chapter: { error: "offline" }, downloaded: new Set() });
export const HugeBook = screen({ contents: HUGE_CONTENTS, path: `${SLUG}/part-0/9.md` });
