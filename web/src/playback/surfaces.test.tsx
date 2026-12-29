// The playback surfaces as mounted in the app: which of them follow the clock,
// and which command each control calls. Stores stand in for the engine.

// Loaded before any document exists. Otherwise its style cache would keep the
// first test's document and fail in the next one.
import "@mui/material";
import { test } from "bun:test";
import assert from "node:assert/strict";
import { mergeFixtures } from "@construct/core";
import { RegistryContext } from "@effect/atom-react";
import { Layer } from "effect";
import type { AtomRegistry } from "effect/reactivity";
import { Profiler, type ReactNode } from "react";
import type { ReadableStore } from "@/_store/store.domain.ts";
import type { AudioTime } from "@/audio/playback.domain.ts";
import { English } from "@/i18n/i18n.fixtures.ts";
import { withDocument } from "@/testing/dom.ts";
import { seededRegistry } from "@/testing/registry.ts";
import type { PlaybackCommands } from "./playback.domain.ts";
import {
  Around,
  CATALOG,
  engine,
  type EngineState,
  INERT,
  PLAYING_STATE,
} from "./playback.fixtures.ts";
import { CLOSED_SHEET } from "./playback-sheet.domain.ts";
import { openPlaybackSheet, playbackSheet } from "./playback.model.ts";
import { Playback } from "./playback.service.ts";

type Connectors =
  & typeof import("./transport.connector.tsx")
  & typeof import("./now-playing.connector.tsx");

interface Surface {
  readonly stores: Omit<ReturnType<typeof engine>, "fixture">;
  readonly registry: AtomRegistry.AtomRegistry;
  /** Every command called so far. */
  readonly calls: [name: string, ...args: unknown[]][];
  /** Commits of the surface so far. */
  readonly renders: () => number;
  /** Subscriptions to the clock right now. */
  readonly clockReaders: () => number;
  readonly act: (change: () => void) => Promise<void>;
  readonly tick: (currentTime: number) => Promise<void>;
  readonly show: (next: ReactNode) => Promise<void>;
  readonly find: (label: string) => HTMLElement;
}

/** Mount `ui` over an engine in `state` and hand the test its handles. */
const surface = (
  ui: (connectors: Connectors) => ReactNode,
  run: (surface: Surface, connectors: Connectors) => Promise<void>,
  state: EngineState = PLAYING_STATE,
) =>
  withDocument(async () => {
    const { act } = await import("react");
    const { createRoot } = await import("react-dom/client");
    const connectors = {
      ...await import("./transport.connector.tsx"),
      ...await import("./now-playing.connector.tsx"),
    };
    const { fixture: _, ...stores } = engine(state);
    const calls: Surface["calls"] = [];
    const commands = Object.fromEntries(
      Object.keys(INERT).map((name) => [
        name,
        // Buttons hand over their event, which no command reads.
        (...args: unknown[]) =>
          void calls.push([name, ...args.filter((arg) => typeof arg !== "object")]),
      ]),
    ) as unknown as PlaybackCommands;
    let clockReaders = 0;
    const clock: ReadableStore<AudioTime> = {
      get: stores.clock.get,
      subscribe: (listener) => {
        clockReaders++;
        const stop = stores.clock.subscribe(listener);
        return () => {
          clockReaders--;
          stop();
        };
      },
    };
    const registry = seededRegistry(
      Layer.merge(
        Layer.succeed(Playback, { ...stores, clock, commands }),
        mergeFixtures(English, Around),
      ),
    );
    let renders = 0;
    const root = createRoot(document.body.appendChild(document.createElement("div")));
    const show = (next: ReactNode) =>
      act(async () =>
        root.render(
          <RegistryContext.Provider value={registry}>
            <Profiler id="surface" onRender={() => void renders++}>{next}</Profiler>
          </RegistryContext.Provider>,
        )
      );
    await show(ui(connectors));
    const change: Surface["act"] = (apply) => act(async () => apply());
    try {
      await run({
        stores,
        registry,
        calls,
        renders: () => renders,
        clockReaders: () => clockReaders,
        act: change,
        tick: (currentTime) =>
          change(() => stores.clock.set((time) => ({ ...time, currentTime }))),
        show,
        find: (label) => {
          const found = document.querySelector<HTMLElement>(`[aria-label="${label}"]`);
          assert.ok(found, `no element labelled ${label}`);
          return found;
        },
      }, connectors);
    } finally {
      await act(async () => root.unmount());
    }
    assert.equal(clockReaders, 0, "an unmounted surface still follows the clock");
  });

const rendersOn = async (s: Surface, change: () => Promise<void>): Promise<number> => {
  const before = s.renders();
  await change();
  return s.renders() - before;
};

test("only a shown now-playing row follows the clock", () =>
  surface(
    ({ NowPlayingRowConnector }) => <NowPlayingRowConnector hidden onGoTo={() => undefined} />,
    async (s, { NowPlayingRowConnector }) => {
      assert.equal(s.clockReaders(), 0);
      assert.equal(await rendersOn(s, () => s.tick(400)), 0);

      await s.show(<NowPlayingRowConnector hidden={false} onGoTo={() => undefined} />);
      assert.equal(s.clockReaders(), 1);
      assert.equal(await rendersOn(s, () => s.tick(401)), 1);

      // Pausing takes the row out of the dock, and off the clock.
      await s.act(() => s.stores.transport.set((p) => ({ ...p, playing: false })));
      assert.equal(s.clockReaders(), 0);
      assert.equal(await rendersOn(s, () => s.tick(402)), 0);
    },
  ));

test("only an open playback sheet follows the clock", () =>
  surface(({ PlaybackSheetConnector }) => <PlaybackSheetConnector />, async (s) => {
    assert.equal(s.clockReaders(), 0);
    assert.equal(await rendersOn(s, () => s.tick(400)), 0);

    await s.act(() => s.registry.set(openPlaybackSheet, undefined));
    assert.equal(s.clockReaders(), 1);
    assert.match(document.body.textContent, /6:40/);
    assert.ok(await rendersOn(s, () => s.tick(460)) > 0);
    assert.match(document.body.textContent, /7:40/);

    await s.act(() => s.registry.set(playbackSheet, CLOSED_SHEET));
    assert.equal(s.clockReaders(), 0);
    assert.equal(await rendersOn(s, () => s.tick(500)), 0);
  }));

test("the sentences do not render on a clock tick, and only two change per sentence", () => {
  let listRenders = 0;
  const sentences = [...PLAYING_STATE.readAlong.sentences];
  // The list maps its sentences once per render.
  Object.defineProperty(sentences, "map", {
    value: (...args: Parameters<string[]["map"]>) => {
      listRenders++;
      return Array.prototype.map.apply(sentences, args);
    },
  });
  const state = { ...PLAYING_STATE, readAlong: { ...PLAYING_STATE.readAlong, sentences } };
  return surface(
    ({ AudiobookPlayerConnector }) => <AudiobookPlayerConnector contentMaxWidth={16} lineHeight={1.8} />,
    async (s) => {
      const mounted = listRenders;
      assert.ok(mounted > 0);
      const active = () =>
        [...document.querySelectorAll("[data-sent][data-active]")]
          .map((el) => el.getAttribute("data-sent"));
      assert.deepEqual(active(), ["2"]);
      for (const time of [313, 314, 315]) await s.tick(time);
      assert.equal(listRenders, mounted);
      await s.act(() => s.stores.readAlong.set((r) => ({ ...r, currentIdx: 3 })));
      assert.equal(listRenders, mounted + 1);
      assert.deepEqual(active(), ["3"]);
    },
    state,
  );
});

test("a return to the top stops following the voice, as the reader's own scroll does", () =>
  surface(
    ({ AudiobookPlayerConnector }) => <AudiobookPlayerConnector contentMaxWidth={16} lineHeight={1.8} />,
    async (s) => {
      const { returnToTop } = await import("@/reader/status-bar-scroll.ts");
      const scroller = document.querySelector<HTMLElement>("[data-lv-scroller=reader]")!;
      const pressed = () => document.querySelectorAll('[aria-pressed="true"]').length;
      const before = pressed();
      await s.act(() => {
        scroller.scrollTop = 600;
        returnToTop(scroller);
      });
      assert.equal(pressed(), before - 1);
    },
  ));

test("a chapter change never credits the old position to the new chapter", () => {
  const saved: [string, number][] = [];
  return surface(
    ({ AudiobookPlayerConnector }) => (
      <AudiobookPlayerConnector
        contentMaxWidth={16}
        lineHeight={1.8}
        onSaveScroll={(path, ratio) => saved.push([path, ratio])}
      />
    ),
    async (s) => {
      await s.tick(630);
      // As the engine does it: the transport is published before the clock's
      // subscribers hear about the new position.
      await s.act(() => {
        const next = { ...s.stores.transport.get() };
        s.stores.clock.set({ currentTime: 0, duration: 1000, currentProgress: 0 });
        s.stores.transport.set({
          ...next,
          nowPlaying: { ...next.nowPlaying!, chapterPath: "tide/3.md" },
        });
      });
      assert.ok(saved.some(([path, ratio]) => path === "tide/2.md" && ratio === 0.5));
      assert.deepEqual(saved.filter(([path, ratio]) => path === "tide/3.md" && ratio !== 0), []);
    },
  );
});

test("scrubbing previews locally and seeks once, when it is released", () =>
  surface(({ PlaybackBarConnector }) => <PlaybackBarConnector />, async (s) => {
    const thumb = document.querySelector<HTMLInputElement>("input[type=range]")!;
    const slider = thumb.closest<HTMLElement>(".MuiSlider-root")!;
    slider.getBoundingClientRect = () =>
      ({ left: 0, right: 100, width: 100, top: 0, bottom: 10, height: 10, x: 0, y: 0 }) as DOMRect;
    const mouse = (target: EventTarget, type: string, clientX: number) =>
      s.act(() =>
        void target.dispatchEvent(
          new MouseEvent(type, { bubbles: true, cancelable: true, button: 0, buttons: 1, clientX }),
        )
      );
    await mouse(slider, "mousedown", 25);
    await mouse(document, "mousemove", 40);
    await mouse(document, "mousemove", 50);
    // The preview holds against the clock.
    await s.tick(320);
    assert.equal(thumb.value, "630");
    assert.match(document.body.textContent, /10:30/);
    assert.deepEqual(s.calls, []);
    await mouse(document, "mouseup", 50);
    assert.deepEqual(s.calls, [["seek", 630]]);
  }));

test("a known timeline stays while playback buffers", () =>
  surface(({ PlaybackBarConnector }) => <PlaybackBarConnector />, async (s) => {
    const before = document.querySelector("input[type=range]");
    await s.act(() =>
      s.stores.transport.set((p) => ({ ...p, playing: false, buffering: true, loading: true }))
    );
    assert.equal(document.querySelector("input[type=range]"), before);
    // Without a length there is nothing to scrub, so the stage is shown.
    await s.act(() => s.stores.clock.set({ currentTime: 0, duration: 0, currentProgress: 0 }));
    assert.equal(document.querySelector("input[type=range]"), null);
  }));

test("every control calls its command inside the tap", () =>
  surface(
    ({ AudiobookPlayerConnector, PlaybackSheetConnector }) => (
      <>
        <AudiobookPlayerConnector contentMaxWidth={16} lineHeight={1.8} />
        <PlaybackSheetConnector />
      </>
    ),
    async (s) => {
      const { act } = await import("react");
      const tapped = (target: HTMLElement, expected: Surface["calls"]) => {
        act(() => {
          s.calls.length = 0;
          target.click();
          // Still inside the tap: no microtask, timer or render has run.
          assert.deepEqual(s.calls, expected);
        });
      };
      tapped(s.find("Pause"), [["togglePlay"]]);
      tapped(s.find("Next chapter"), [["nextChapter"]]);
      tapped(s.find("Previous chapter"), [["prevChapter"]]);
      tapped(s.find("Forward 15 seconds"), [["skip", 15]]);
      tapped(document.querySelector<HTMLElement>("[data-sent='4']")!, [["seekToSentence", 4]]);

      await s.act(() => s.registry.set(openPlaybackSheet, undefined));
      const voice = document.querySelector<HTMLElement>("[data-testid='playback-voice'] [role=combobox]")!;
      await s.act(() =>
        void voice.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, button: 0 }))
      );
      const bella = [...document.querySelectorAll<HTMLElement>("[role=option]")]
        .find((option) => option.textContent.includes("Bella"))!;
      tapped(bella, [["chooseVoice", CATALOG.installed_voices[1]]]);
    },
  ));
