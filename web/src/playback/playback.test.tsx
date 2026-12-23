import { test } from "bun:test";
import assert from "node:assert/strict";
import { RegistryContext, useAtomValue } from "@effect/atom-react";
import { Layer } from "effect";
import { memoryStore } from "@/_store/store.domain.ts";
import { deviceLanguage } from "@/i18n/device-language.ts";
import { I18n } from "@/i18n/i18n.service.ts";
import { withDocument } from "@/testing/dom.ts";
import { seededRegistry } from "@/testing/registry.ts";
import { createEnginePort, enginePort, type PublishedEngine } from "./engine-port.ts";
import {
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
