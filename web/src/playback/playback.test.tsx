// Loaded before any document exists, or its style cache would keep the first one.
import "@mui/material";
import { test } from "bun:test";
import assert from "node:assert/strict";
import { mergeFixtures } from "@construct/core";
import { RegistryContext, useAtomValue } from "@effect/atom-react";
import { Layer } from "effect";
import { memoryStore } from "@/_store/store.domain.ts";
import { deviceLanguage } from "@/i18n/device-language.ts";
import { English } from "@/i18n/i18n.fixtures.ts";
import { I18n } from "@/i18n/i18n.service.ts";
import { withDocument } from "@/testing/dom.ts";
import { seededRegistry } from "@/testing/registry.ts";
import { createEnginePort, enginePort, type PublishedEngine } from "./engine-port.ts";
import { Covers, Noon } from "./playback.fixtures.ts";
import {
  openPlaybackSheet,
  playbackClock,
  playbackCommands,
  playbackPreparation,
  playbackReadAlong,
  playbackTransport,
} from "./playback.model.ts";
import { Playback } from "./playback.service.ts";

test("a tap in a Connector reaches the audio element's play() in the same task", () =>
  withDocument(async () => {
    const { act } = await import("react");
    const { createRoot } = await import("react-dom/client");
    const { AudioPlayerProvider } = await import("@/audio/player");
    const { PlaybackEngineBridge } = await import("./engine-bridge.ts");

    let played = 0;
    HTMLMediaElement.prototype.play = async function play() {
      played++;
    };
    const registry = seededRegistry(
      Layer.mergeAll(Layer.sync(I18n, deviceLanguage), Layer.succeed(Playback, enginePort)),
    );
    // The production shape: a Connector reads the commands and calls one from
    // its event handler. The engine behind it is the real one.
    function PlayConnector() {
      const { togglePlay } = useAtomValue(playbackCommands);
      return <button type="button" onClick={togglePlay}>play</button>;
    }
    const host = document.body.appendChild(document.createElement("div"));
    const root = createRoot(host);
    await act(async () =>
      root.render(
        <RegistryContext.Provider value={registry}>
          <AudioPlayerProvider>
            <PlaybackEngineBridge />
            <PlayConnector />
          </AudioPlayerProvider>
        </RegistryContext.Provider>,
      )
    );

    assert.equal(played, 0);
    act(() => {
      host.querySelector("button")!.click();
      // Still inside the click: no microtask, timer or render has run.
      assert.equal(played, 1);
    });

    await act(async () => root.unmount());
  }));

test("play, resume and a sentence tap reach play() in the tap; a new source plays when it is ready", () =>
  withDocument(async () => {
    const { act } = await import("react");
    const { createRoot } = await import("react-dom/client");
    const { AudioPlayerProvider } = await import("@/audio/player");
    const { PlaybackEngineBridge } = await import("./engine-bridge.ts");
    const { AudiobookPlayerConnector, PlaybackSheetConnector } = await import("./transport.connector.tsx");

    const media: string[] = [];
    let paused = true;
    const element = HTMLMediaElement.prototype;
    element.play = async function play() {
      paused = false;
      media.push(`play ${new URL(this.src).pathname}`);
      this.dispatchEvent(new Event("play"));
    };
    element.pause = function pause() {
      if (!paused) media.push("pause");
      paused = true;
      this.dispatchEvent(new Event("pause"));
    };
    element.load = () => undefined;
    Object.defineProperty(element, "paused", { configurable: true, get: () => paused });

    const voices = ["heart", "bella"].map((id) => ({
      id, label: id, status: "ready", audio_hash: `${id}-audio`, marks_hash: `${id}-marks`, bytes: 1,
    }));
    const answers: Record<string, unknown> = {
      "/api/speech/tide": {
        chapters: ["1", "2"].map((n) => ({ id: `audio/en/${n}.md`, default_voice: "heart", voices })),
      },
      "/api/spoken": { lang: "en", sentences: ["One.", "Two.", "Three."] },
    };
    const marks = [0, 1, 2].map((idx) => ({ idx, start_ms: idx * 1000, end_ms: idx * 1000 + 900 }));
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const { pathname } = new URL(String(input instanceof Request ? input.url : input), location.href);
      const answer = pathname.endsWith("-marks") ? marks : answers[pathname];
      return new Response(JSON.stringify(answer ?? {}), { status: answer ? 200 : 404 });
    }) as typeof fetch;

    const registry = seededRegistry(
      Layer.merge(
        Layer.succeed(Playback, enginePort),
        mergeFixtures(English, mergeFixtures(Covers, Noon)),
      ),
    );
    const root = createRoot(document.body.appendChild(document.createElement("div")));
    await act(async () =>
      root.render(
        <RegistryContext.Provider value={registry}>
          <AudioPlayerProvider>
            <PlaybackEngineBridge />
            <AudiobookPlayerConnector contentMaxWidth={16} lineHeight={1.8} />
            <PlaybackSheetConnector />
          </AudioPlayerProvider>
        </RegistryContext.Provider>,
      )
    );
    const settled = async (done: () => boolean) => {
      for (let i = 0; i < 100 && !done(); i++) {
        await act(() => new Promise((resolve) => setTimeout(resolve, 20)));
      }
      assert.ok(done(), `still waiting after ${JSON.stringify(media)}`);
    };
    /** What the media element was told before the tap's task ended. */
    const tap = (target: Element | null | undefined): string[] => {
      assert.ok(target instanceof HTMLElement);
      media.length = 0;
      let inTap: string[] = [];
      act(() => {
        target.click();
        inTap = [...media];
      });
      return inTap;
    };
    const button = (label: string) => document.querySelector(`button[aria-label="${label}"]`);
    const sentence = (index: number) => document.querySelector(`[data-sent="${index}"]`);

    await act(async () =>
      enginePort.commands.playChapter(
        { bookSlug: "tide", bookLabel: "Tide", cover: false, chapterPath: "tide/1.md", lang: "en", rendition: "audio" },
        [{ path: "tide/1.md", label: "One" }, { path: "tide/2.md", label: "Two" }],
      )
    );
    await settled(() => sentence(2) !== null && enginePort.transport.get().voices.length === 2);
    assert.deepEqual(media, [], "opening a chapter must not start it");

    const heart = "play /api/blob/heart-audio";
    assert.deepEqual(tap(button("Play")), [heart]);
    assert.deepEqual(tap(button("Pause")), ["pause"]);
    assert.deepEqual(tap(button("Play")), [heart], "resume");
    assert.deepEqual(tap(sentence(1)), [heart], "sentence");

    // A voice change keeps the current audio until the new one can start.
    await act(async () => registry.set(openPlaybackSheet, undefined));
    await act(async () =>
      document.querySelector("[data-testid='playback-voice'] [role=combobox]")!
        .dispatchEvent(new MouseEvent("mousedown", { bubbles: true, button: 0 }))
    );
    const bella = [...document.querySelectorAll("[role=option]")]
      .find((option) => option.textContent === "bella");
    assert.deepEqual(tap(bella), []);
    assert.equal(enginePort.transport.get().voiceBusy, true);
    await settled(() => media.length === 2);
    assert.deepEqual(media, ["pause", "play /api/blob/bella-audio"]);

    // The next chapter silences this one in the tap, then starts by itself.
    assert.deepEqual(tap(button("Next chapter")), ["pause"]);
    assert.equal(enginePort.transport.get().nowPlaying?.chapterPath, "tide/2.md");
    await settled(() => media.length === 2);
    assert.match(media[1]!, /^play /);

    await act(async () => root.unmount());
  }));

test("each playback atom wakes only its own readers", () =>
  withDocument(async () => {
    const { act } = await import("react");
    const { createRoot } = await import("react-dom/client");
    const port = createEnginePort();
    const registry = seededRegistry(Layer.succeed(Playback, port));
    const clock = memoryStore({ currentTime: 0, duration: 60, currentProgress: 0 });
    const player = { ...port.transport.get(), ...port.commands };
    const engine: PublishedEngine = {
      player,
      readAlong: port.readAlong.get(),
      preparation: null,
      clock,
    };
    port.publish(engine);

    const renders = { transport: 0, readAlong: 0, preparation: 0, clock: 0 };
    const atoms = {
      transport: playbackTransport,
      readAlong: playbackReadAlong,
      preparation: playbackPreparation,
      clock: playbackClock,
    };
    function Reader({ name }: { name: keyof typeof atoms }) {
      useAtomValue<unknown>(atoms[name]);
      renders[name]++;
      return null;
    }
    const root = createRoot(document.createElement("div"));
    await act(async () =>
      root.render(
        <RegistryContext.Provider value={registry}>
          <Reader name="transport" />
          <Reader name="readAlong" />
          <Reader name="preparation" />
          <Reader name="clock" />
        </RegistryContext.Provider>,
      )
    );
    const after = async (change: () => void) => {
      const before = { ...renders };
      await act(async () => change());
      return Object.keys(atoms).filter((name) =>
        renders[name as keyof typeof atoms] !== before[name as keyof typeof atoms]
      );
    };

    assert.deepEqual(
      await after(() => clock.set({ currentTime: 1, duration: 60, currentProgress: 0.5 })),
      ["clock"],
    );
    const readAlong = { ...engine.readAlong, currentIdx: 1 };
    assert.deepEqual(await after(() => port.publish({ ...engine, readAlong })), ["readAlong"]);
    const preparation = { phase: "queued", voice: "v", label: "V", startedAt: 0 } as const;
    assert.deepEqual(
      await after(() => port.publish({ ...engine, readAlong, preparation })),
      ["preparation"],
    );
    assert.deepEqual(
      await after(() =>
        port.publish({ ...engine, readAlong, preparation, player: { ...player, playing: true } })
      ),
      ["transport"],
    );
    await act(async () => root.unmount());
  }));

test("the engine's clock is followed only while something reads it", () => {
  const port = createEnginePort();
  let subscribers = 0;
  const source = memoryStore({ currentTime: 0, duration: 0, currentProgress: 0 });
  port.publish({
    player: { ...port.transport.get(), ...port.commands },
    readAlong: port.readAlong.get(),
    preparation: null,
    clock: {
      get: source.get,
      subscribe: (listener) => {
        subscribers++;
        const stop = source.subscribe(listener);
        return () => {
          subscribers--;
          stop();
        };
      },
    },
  });
  assert.equal(subscribers, 0);
  const stop = port.clock.subscribe(() => undefined);
  assert.equal(subscribers, 1);
  stop();
  assert.equal(subscribers, 0);
});

test("a command without an engine fails loudly", () => {
  assert.throws(() => createEnginePort().commands.togglePlay(), /before the engine mounted/);
});
