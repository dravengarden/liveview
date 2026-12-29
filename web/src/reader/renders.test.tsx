// What must stay still: the clock ticks four times a second while a chapter is
// read aloud, and scrolling fires on every display frame. Neither may render
// the article, a contents row, or anything of the app around them.

import { test } from "bun:test";
import assert from "node:assert/strict";
import { RegistryContext } from "@effect/atom-react";
import { Effect, Layer } from "effect";
import type { ReactNode } from "react";
import { memoryStore } from "@/_store/store.domain.ts";
import type { AudioTime } from "@/audio/playback.domain.ts";
import { SignInOff } from "@/account/account.fixtures.ts";
import { Connected, NoReleaseChannel } from "@/app/connection.fixtures.ts";
import { English } from "@/i18n/i18n.fixtures.ts";
import { Shelved } from "@/library/library.fixtures.ts";
import { Nothing as Silent } from "@/playback/playback.fixtures.ts";
import { FixedPageStyle, Normal } from "@/settings/settings.fixtures.ts";
import { NOTHING_SYNCING, rollUp } from "@/sync/narration.domain.ts";
import { Build, Downloading, Quiet, Undisturbed } from "@/sync/sync.fixtures.ts";
import { Narration } from "@/sync/sync.service.ts";
import type { PlaybackTransport } from "@/playback/playback.domain.ts";
import { Playback } from "@/playback/playback.service.ts";
import { withDocument } from "@/testing/dom.ts";
import { seededRegistry } from "@/testing/registry.ts";
import type { NarrationFrame } from "./readAlong.domain.ts";
import { BookOpen, OpenChapter, PlayingContents } from "./reader.fixtures.ts";
import type { ReaderLocation } from "./location.domain.ts";
import { Article, ReadAlong, ReaderNavigation } from "./reader.service.ts";

/** React gives a DOM element a new props object whenever the component that
 *  renders it runs, and keeps the old one otherwise. */
function propsOf(element: Element): unknown {
  const key = Object.keys(element).find((name) => name.startsWith("__reactProps$"));
  assert.ok(key, "the element is not rendered by React");
  return Reflect.get(element, key);
}
/** Reports which of `elements` were rendered since the last call. */
function watchRenders(elements: readonly Element[]): () => Element[] {
  let before = elements.map(propsOf);
  return () => {
    const now = elements.map(propsOf);
    const rendered = elements.filter((_, i) => now[i] !== before[i]);
    before = now;
    return rendered;
  };
}

const CHAPTER_PATH = "field-guide/shore/tides.md";

function aloud() {
  const clock = memoryStore<AudioTime>({ currentTime: 0, duration: 60, currentProgress: 0 });
  const transport = memoryStore<PlaybackTransport>({
    voices: [],
    voiceBusy: false,
    voiceError: null,
    nowPlaying: {
      bookSlug: "field-guide",
      bookLabel: "Field Guide",
      cover: false,
      chapterPath: CHAPTER_PATH,
      chapterLabel: "Reading the tides",
      lang: "en",
      rendition: "text",
    },
    playing: true,
    buffering: false,
    loading: false,
    error: null,
    rate: 1,
    canPrev: false,
    canNext: false,
    queue: [],
    queueIndex: 0,
    sleepMinutes: 0,
    sleepRemainingMin: 0,
    syncNotice: null,
  });
  const none = (): void => undefined;
  const layer = Layer.succeed(Playback, {
    clock,
    transport,
    readAlong: memoryStore({ sentences: [], transcriptUnavailable: false, currentIdx: 0 }),
    preparation: memoryStore(null),
    commands: {
      chooseVoice: none,
      replaySentence: none,
      playChapter: none,
      togglePlay: none,
      seek: none,
      skip: none,
      seekToSentence: none,
      goToChapter: none,
      setSleepTimer: none,
      setRate: none,
      nextChapter: none,
      prevChapter: none,
      stop: none,
    },
  });
  return {
    layer,
    transport,
    tick: (seconds: number) =>
      clock.set({ currentTime: seconds, duration: 60, currentProgress: 0.5 }),
  };
}

/** Render `node` with `layers`, each replacing the ones before it. */
async function mounted(
  node: ReactNode,
  layers: readonly Layer.Layer<never>[],
  run: (host: HTMLElement, act: typeof import("react").act) => Promise<void>,
): Promise<void> {
  const { act } = await import("react");
  const { createRoot } = await import("react-dom/client");
  const registry = seededRegistry(layers.reduce((merged, next) => Layer.merge(merged, next)));
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  await act(async () =>
    root.render(<RegistryContext.Provider value={registry}>{node}</RegistryContext.Provider>)
  );
  await run(host, act);
  await act(async () => root.unmount());
  host.remove();
}

test("clock ticks and scrolling move the narration without rendering the article", () =>
  withDocument(async () => {
    const { ContentConnector } = await import("./content.connector.tsx");
    const { ScrollToTopConnector } = await import("./scroll-to-top.connector.tsx");
    const { createArticleHost } = await import("./article-host.ts");
    const player = aloud();
    const narrated: NarrationFrame[] = [];
    const saved: number[] = [];
    const following = memoryStore(false);
    const readAlong = Layer.succeed(ReadAlong, {
      following,
      toggleFollow: () => following.set((prev) => !prev),
      narrate: (frame) => void narrated.push(frame),
      attach: () => () => undefined,
    });
    const article = Layer.succeed(
      Article,
      createArticleHost({
        savedScroll: () => 0,
        watchPosition: () => () => undefined,
        saveScroll: (_path, ratio) => void saved.push(ratio),
        openChapter: () => undefined,
        readAlong: { attach: () => () => undefined, following },
      }),
    );
    // Slots are module-level in the app; they are stable here too.
    let slotRenders = 0;
    const playbackBar = (): ReactNode => {
      slotRenders++;
      return <output>transport</output>;
    };
    const scrollToTop = (scroller: { readonly current: HTMLElement | null }): ReactNode => (
      <ScrollToTopConnector targetRef={scroller} />
    );

    await mounted(
      <ContentConnector playbackBar={playbackBar} scrollToTop={scrollToTop} navbarAtBottom={false} />,
      [OpenChapter, English, player.layer, readAlong, article],
      async (host, act) => {
        const scroller = host.querySelector<HTMLElement>('[data-lv-scroller="reader"]')!;
        const body = scroller.querySelector(".markdown-body")!;
        const button = host.querySelector('[aria-label="Scroll to top"]')!;
        assert.ok(scroller && body && button);
        // Drawn into the HTML after React wrote it, like a diagram.
        body.appendChild(document.createElement("svg"));
        const articleRenders = watchRenders([scroller, body]);
        const buttonRenders = watchRenders([button]);
        slotRenders = 0;
        narrated.length = 0;

        for (const second of [1, 2, 3, 4]) await act(async () => player.tick(second));
        assert.deepEqual(narrated.map((frame) => frame.currentTime), [1, 2, 3, 4]);
        assert.deepEqual(articleRenders(), []);
        assert.equal(slotRenders, 0);

        Object.defineProperty(scroller, "scrollHeight", { value: 5000 });
        Object.defineProperty(scroller, "clientHeight", { value: 1000 });
        // Past the restore window, in which positions are not saved.
        await act(() => new Promise((resolve) => setTimeout(resolve, 750)));
        articleRenders();
        buttonRenders();
        for (const top of [200, 800, 1600, 2400, 4000]) {
          await act(async () => {
            scroller.scrollTop = top;
            scroller.dispatchEvent(new Event("scroll"));
          });
        }
        assert.deepEqual(articleRenders(), []);
        // The one thing scrolling shows: the way back up, once.
        assert.deepEqual(buttonRenders(), [button]);
        await act(async () => {
          scroller.dispatchEvent(new Event("scrollend"));
          await new Promise((resolve) => setTimeout(resolve, 200));
        });
        assert.equal(saved.at(-1), 1);
        assert.deepEqual(articleRenders(), []);

        // Following is shown by the transport alone.
        await act(async () => following.set(true));
        assert.equal(slotRenders, 1);
        assert.deepEqual(articleRenders(), []);
        assert.ok(body.querySelector("svg"), "React rewrote the article");
      },
    );
  }));

test("clock ticks render the playing row's clock and no contents row", () =>
  withDocument(async () => {
    const { ContentsConnector } = await import("./contents.connector.tsx");
    const player = aloud();
    await mounted(
      <ContentsConnector
        visible
        persistent
        onSelected={() => undefined}
      />,
      [PlayingContents, English, player.layer],
      async (host, act) => {
        const rows = [...host.querySelectorAll("[data-path]")];
        assert.ok(rows.length > 3);
        const rendered = watchRenders(rows);
        const playing = host.querySelector(`[data-path="${CHAPTER_PATH}"]`)!;
        assert.match(playing.textContent, /0:00 \/ 1:00/);

        for (const second of [10, 20, 30]) await act(async () => player.tick(second));
        assert.match(playing.textContent, /0:30 \/ 1:00/);
        assert.deepEqual(rendered(), []);

        const scroller = host.querySelector("nav, ul")!.parentElement!;
        await act(async () => void scroller.dispatchEvent(new Event("scroll")));
        assert.deepEqual(rendered(), []);

        // Control: a change the rows do show is seen by the same measurement.
        await act(async () => {
          host.querySelector<HTMLElement>('[data-path="field-guide/hills"]')!.click();
        });
        assert.ok(rendered().length > 0);
      },
    );
  }));

test("a closed drawer's contents do not follow the clock", () =>
  withDocument(async () => {
    const { ContentsConnector } = await import("./contents.connector.tsx");
    const player = aloud();
    await mounted(
      <ContentsConnector
        visible={false}
        persistent={false}
        onSelected={() => undefined}
      />,
      [PlayingContents, English, player.layer],
      async (host, act) => {
        const before = host.innerHTML;
        for (const second of [10, 20, 30]) await act(async () => player.tick(second));
        assert.equal(host.innerHTML, before);
      },
    );
  }));

test("the root renders neither for the clock, nor for generation progress, nor for scrolling", () =>
  withDocument(async () => {
    const { Profiler } = await import("react");
    const { App } = await import("@/App.tsx");
    const player = aloud();
    const generating = (done: number) => ({
      ...NOTHING_SYNCING,
      ...rollUp([
        { book_slug: "field-guide", done, total: 100, pending: 100 - done, failed: 0 },
        { book_slug: "tides", done: 1, total: 2, pending: 1, failed: 0 },
      ]),
    });
    const status = memoryStore(generating(1));
    const narration = Layer.succeed(Narration, {
      status,
      refresh: Effect.void,
      poll: Effect.void,
    });
    const location = memoryStore<ReaderLocation>({
      path: CHAPTER_PATH,
      lang: "en",
      rendition: "text",
    });
    const chapter = memoryStore({
      content: "<h1>Reading the tides</h1>",
      fileType: "markdown" as const,
      error: null,
      untranslated: null,
    });
    const none = (): void => undefined;
    const navigation = Layer.succeed(ReaderNavigation, {
      location,
      chapter: chapter as never,
      openFile: none,
      openChapter: none,
      retry: none,
      enterBook: none,
      openAudiobook: none,
      backToLanding: none,
      switchLang: none,
      switchRendition: none,
      followAudioChapter: none,
      applyLive: none,
      start: () => none,
    });
    let commits = 0;
    await mounted(
      <Profiler id="app" onRender={() => void commits++}><App /></Profiler>,
      [
        Silent, Shelved, Normal, FixedPageStyle, Quiet, Downloading, Build, Undisturbed,
        Connected, SignInOff, NoReleaseChannel, BookOpen, English, player.layer, narration, navigation,
      ],
      async (host, act) => {
        const pick = (selector: string): HTMLElement => {
          const found = host.querySelector<HTMLElement>(selector);
          assert.ok(found, selector);
          return found;
        };
        const title = pick('[aria-label="Scroll to bottom"]');
        const scroller = pick('[data-lv-scroller="reader"]');
        const shelf = pick('[data-lv-scroller="shelf"]');
        // frame > view stack > the shelf's layer > … > the shelf's scroller
        let layer: HTMLElement = shelf;
        while (layer.parentElement!.parentElement!.parentElement !== host) {
          layer = layer.parentElement!;
        }
        const frame = layer.parentElement!.parentElement!;
        assert.equal(getComputedStyle(layer).display, "none");
        const parts = {
          frame,
          layer,
          shelf,
          bar: pick('[data-lv-shell-bar="true"]'),
          title,
          speak: pick('[aria-label="Stop reading aloud"]'),
          article: scroller,
        };
        const rendered = watchRenders(Object.values(parts));
        const names = (): string[] => {
          const changed = rendered();
          return Object.entries(parts).filter(([, e]) => changed.includes(e)).map(([name]) => name);
        };

        commits = 0;
        for (const second of [1, 2, 3, 4]) await act(async () => player.tick(second));
        assert.deepEqual(names(), []);
        assert.ok(commits > 0, "the transport follows the clock");

        for (let done = 2; done < 40; done++) await act(async () => status.set(generating(done)));
        assert.deepEqual(names(), []);

        commits = 0;
        for (const top of [10, 40, 90]) {
          await act(async () => {
            scroller.scrollTop = top;
            scroller.dispatchEvent(new Event("scroll"));
          });
        }
        assert.deepEqual(names(), []);
        assert.equal(commits, 0, "a scroll reaches no component");

        // Control: the same measurement sees what does change the root.
        const around = watchRenders([frame, layer]);
        await act(async () => location.set((now) => ({ ...now, path: null })));
        assert.deepEqual(around(), [frame, layer]);
        assert.equal(getComputedStyle(layer).display, "flex");
        assert.equal(host.querySelector('[data-lv-scroller="reader"]'), null);
        assert.equal(host.querySelector('[data-lv-scroller="shelf"]'), shelf);
      },
    );
  }));
