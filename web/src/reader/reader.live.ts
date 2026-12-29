import { Effect, Layer } from "effect";
import { memoryStore } from "@/_store/store.domain.ts";
import { enginePort } from "@/playback/engine-port.ts";
import { libraryEvicted } from "@/replica/mod.ts";
import { haptic } from "@/shell/haptics.ts";
import { createArticleHost } from "./article-host.ts";
import { createBookPrefs } from "./book-prefs.ts";
import { createReaderCatalog } from "./catalog.ts";
import { createContentsPane } from "./contents-pane.ts";
import { createReaderNavigation } from "./navigation.ts";
import type { Notice } from "./notice.domain.ts";
import { createReaderPage } from "./page.ts";
import { createReadingProgress } from "./progress.ts";
import { createReadAlong } from "./read-along.ts";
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
  type ReaderServices,
  RendererUnavailable,
} from "./reader.service.ts";
import {
  excalidrawDrawing,
  highlightCode,
  loadedTypesetter,
  loadTypesetter,
  openFile,
} from "./renderers.ts";

const Renderers = Layer.succeed(DocumentRenderers, {
  openFile,
  // Already on the page: ready in the same render.
  typesetter: Effect.suspend(() => {
    const ready = loadedTypesetter();
    return ready ? Effect.succeed(ready) : Effect.tryPromise({
      try: loadTypesetter,
      catch: (cause) => new RendererUnavailable({ cause }),
    });
  }),
  highlightCode,
  drawing: excalidrawDrawing,
});

/** One reader: its parts share a navigation epoch and a scroll store. */
const Reader = Layer.unwrap(Effect.sync(() => {
  const notices = memoryStore<Notice | null>(null);
  const tellEviction = (): void => {
    if (libraryEvicted.get()) notices.set({ kind: "downloadsRemoved" });
  };
  tellEviction();
  // The database may answer only after the first page is up.
  libraryEvicted.subscribe(tellEviction);
  const progress = createReadingProgress();
  const catalog = createReaderCatalog(progress);
  const page = createReaderPage();
  const navigation = createReaderNavigation({
    catalog,
    prefs: createBookPrefs(),
    progress,
    offline: page.offline,
    noAudiobook: () => notices.set({ kind: "noAudiobook" }),
  });
  const readAlong = createReadAlong({
    seekToSentence: enginePort.commands.seekToSentence,
    seekTime: (seconds, start) => {
      enginePort.commands.seek(seconds);
      if (start) {
        enginePort.commands.togglePlay();
        haptic("medium");
      }
    },
    buzz: () => haptic("medium"),
    unmatched: () => notices.set({ kind: "unmatched" }),
  });
  const article = createArticleHost({
    savedScroll: progress.savedScroll,
    watchPosition: progress.watchPosition,
    saveScroll: progress.save,
    openChapter: (path, section) => navigation.openChapter(path, "link", section),
    readAlong,
  });
  return Layer.mergeAll(
    Layer.succeed(Article, article),
    Layer.succeed(Contents, { open: createContentsPane }),
    Layer.succeed(Notices, { current: notices }),
    Layer.succeed(ReadAlong, readAlong),
    Layer.succeed(ReaderCatalog, catalog),
    Layer.succeed(ReaderNavigation, navigation),
    Layer.succeed(ReaderPage, page),
    Layer.succeed(ReadingPositions, progress),
  );
}));

/** Every Live layer of the reader feature, merged; `main.tsx` already seeds it. */
export const ReaderLive: Layer.Layer<ReaderServices> = Layer.merge(Renderers, Reader);
