import { test } from "bun:test";
import assert from "node:assert/strict";
import { RegistryContext } from "@effect/atom-react";
import { Effect, Layer } from "effect";
import type { AtomRegistry } from "effect/reactivity";
import type { ReactNode } from "react";
import { memoryStore } from "@/_store/store.domain.ts";
import { I18n } from "@/i18n/i18n.service.ts";
import { en } from "@/locales/en.ts";
import { zh } from "@/locales/zh.ts";
import { withDocument } from "@/testing/dom.ts";
import { seededRegistry } from "@/testing/registry.ts";
import type { DownloadProgress } from "./downloads.domain.ts";
import { NOTHING_SYNCING, rollUp, type SyncStatus } from "./narration.domain.ts";
import { downloadedText } from "./downloaded-text.ts";
import { Downloads, Narration, Reachability } from "./sync.service.ts";
import {
  narrationStrip,
  nothingToWatch,
  pollNarration,
  readingOffline,
} from "./sync.model.ts";
import { watching } from "./watching.ts";

const narrating = (done: number, otherDone = 0): SyncStatus => ({
  ...NOTHING_SYNCING,
  ...rollUp([
    { book_slug: "open", done, total: 1_000, pending: 1_000 - done, failed: 0 },
    { book_slug: "other", done: otherDone, total: 1_000, pending: 1_000 - otherDone, failed: 0 },
  ]),
});

const speaking = Layer.succeed(I18n, {
  messages: { en, zh },
  language: memoryStore<"en" | "zh">("en"),
  setLanguage: () => undefined,
});

/** Narration that records how often it was refreshed and is being polled. */
function narrationService(initial: SyncStatus) {
  const status = memoryStore(initial);
  const calls = { refresh: 0, polling: 0 };
  const layer = Layer.succeed(Narration, {
    status,
    refresh: Effect.sync(() => void calls.refresh++),
    poll: watching(() => {
      calls.polling++;
      return () => calls.polling--;
    }),
  });
  return { status, calls, layer };
}

/** Mount a screen, counting its commits. */
async function mount(registry: AtomRegistry.AtomRegistry, screen: ReactNode) {
  const { act, Profiler } = await import("react");
  const { __unsafe_useEmotionCache } = await import("@emotion/react");
  const { createRoot } = await import("react-dom/client");
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  const seen = { commits: 0 };
  // Emotion keeps one style sheet for the life of the process, but every test
  // has its own document: point it at this one, and empty it at the end.
  let styles: ReturnType<typeof __unsafe_useEmotionCache> = null;
  function Styles() {
    styles = __unsafe_useEmotionCache();
    if (styles) styles.sheet.container = document.head;
    return null;
  }
  const render = (next: ReactNode) =>
    act(async () =>
      root.render(
        <RegistryContext.Provider value={registry}>
          <Styles />
          <Profiler id="screen" onRender={() => void seen.commits++}>{next}</Profiler>
        </RegistryContext.Provider>,
      )
    );
  await render(screen);
  return {
    seen,
    host,
    act: (run: () => void) => act(async () => run()),
    render,
    unmount: async () => {
      await act(async () => root.unmount());
      styles?.sheet.flush();
      if (styles) styles.inserted = {};
    },
  };
}

test("a book's strip atom ignores other books' progress", () => {
  const { status, layer } = narrationService(narrating(1));
  const registry = seededRegistry(layer);
  let notified = 0;
  registry.subscribe(narrationStrip("open"), () => notified++);
  for (let i = 0; i < 50; i++) status.set(narrating(1, i));
  assert.equal(notified, 0);
  status.set(narrating(2, 50));
  assert.equal(notified, 1);
});

test("a watch starts with the first mount, is shared, and stops at once", async () => {
  const { calls, layer } = narrationService(NOTHING_SYNCING);
  const registry = seededRegistry(layer);
  const first = registry.mount(pollNarration);
  const second = registry.mount(pollNarration);
  assert.equal(calls.polling, 1);
  first();
  assert.equal(calls.polling, 1);
  second();
  await new Promise((resolve) => setTimeout(resolve, 5));
  assert.equal(calls.polling, 0);
  registry.mount(nothingToWatch)();
});

test("stored chapters are read once an offline spell lasts, and again in the next", async () => {
  let reads = 0;
  const offline = memoryStore(true);
  const reachable = Layer.succeed(Reachability, {
    offline,
    network: memoryStore("none" as const),
    downloadedText: memoryStore(null),
  });
  assert.equal(seededRegistry(reachable).get(readingOffline), true);
  const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
  const paths = downloadedText(offline, () => {
    reads++;
    return Promise.resolve(new Set(["book/main/en/1.md"]));
  });
  const stop = paths.subscribe(() => undefined);
  const second = paths.subscribe(() => undefined);
  assert.equal(paths.get(), null);
  offline.set(false); // a blip
  await wait(5);
  offline.set(true);
  await wait(1_400);
  assert.equal(reads, 0);
  await wait(200);
  assert.deepEqual([...paths.get() ?? []], ["book/main/en/1.md"]);
  assert.equal(reads, 1);

  offline.set(false);
  assert.equal(paths.get(), null);
  offline.set(true);
  await wait(1_600);
  assert.equal(reads, 2);
  assert.equal(paths.get()?.size, 1);

  // Nothing is measured for nobody.
  second();
  stop();
  assert.equal(paths.get(), null);
  offline.set(false);
  offline.set(true);
  await wait(1_600);
  assert.equal(reads, 2);
});

test("a burst of progress commits the sync strip once, and other books never do", () =>
  withDocument(async () => {
    const { SyncStatusConnector } = await import("./sync.connector.tsx");
    const { status, calls, layer } = narrationService(narrating(0));
    const registry = seededRegistry(Layer.mergeAll(layer, speaking));
    const { seen, host, act, render, unmount } = await mount(
      registry,
      <SyncStatusConnector bookSlug="open" />,
    );
    assert.match(host.textContent ?? "", /0\/1000/);
    assert.equal(calls.refresh, 1);
    assert.equal(calls.polling, 1);

    // The first update after mounting also settles the shell's open-sheet
    // subscription, which costs one empty commit whatever the update is.
    await act(() => status.set(narrating(1)));

    const before = seen.commits;
    await act(() => {
      for (let i = 0; i < 200; i++) status.set(narrating(1, i));
    });
    assert.equal(seen.commits, before);

    await act(() => {
      for (let i = 2; i <= 200; i++) status.set(narrating(i, 200));
    });
    assert.equal(seen.commits, before + 1);
    assert.match(host.textContent ?? "", /200\/1000/);

    // The open book is done: the strip leaves and polling stops with it.
    await act(() => status.set(narrating(1_000, 200)));
    assert.equal(host.textContent, "");
    await new Promise((resolve) => setTimeout(resolve, 5));
    assert.equal(calls.polling, 0);

    await render(<SyncStatusConnector bookSlug={null} />);
    assert.equal(calls.refresh, 2);
    await unmount();
  }));

test("on a desktop the sync strip starts under the header, not over its buttons", () =>
  withDocument(async () => {
    const { SyncStatusConnector } = await import("./sync.connector.tsx");
    const { layer } = narrationService(narrating(0));
    const registry = seededRegistry(Layer.mergeAll(layer, speaking));
    const { host, unmount } = await mount(registry, <SyncStatusConnector bookSlug={null} />);
    const strip = host.querySelector<HTMLElement>('[role="button"]');
    assert.ok(strip);
    // Placed in the content column, never against the viewport.
    const place = () => {
      const { position, top, left } = getComputedStyle(strip);
      return { position, top, left };
    };
    assert.deepEqual(place(), { position: "absolute", top: "0px", left: "0px" });
    // The shelf's toolbar and folder rail overlay its column.
    host.style.setProperty("--lv-toolbar-h", "56px");
    host.style.setProperty("--lv-rail-w", "220px");
    assert.deepEqual(place(), { position: "absolute", top: "56px", left: "220px" });
    await unmount();
  }));

test("a burst of download progress commits only the gauge, once, and not the panel", () =>
  withDocument(async () => {
    const { OfflinePanelConnector } = await import("@/settings/settings.connector.tsx");
    const GIB = 1_073_741_824;
    const at = (cachedCount: number): DownloadProgress => ({
      content: { cached: 1, total: 1, cachedBytes: 0, totalBytes: 0 },
      audio: { usedBytes: 0, cachedCount, network: "wifi" },
      library: { audioBytes: GIB, audioCount: 1_000, textBytes: 0 },
      rememberedAudioBytes: 0,
      speed: null,
      trouble: null,
      keptAudioBytes: 0,
    });
    const progress = memoryStore(at(0));
    let watchers = 0;
    const downloads = Layer.succeed(Downloads, {
      capabilities: memoryStore({
        downloads: true,
        inBrowser: false,
        browserAudio: false,
        installed: false,
        canKeepStorage: false,
      }),
      progress,
      watch: watching(() => {
        watchers++;
        return () => watchers--;
      }),
      capGb: memoryStore(20),
      wifiOnly: memoryStore(false),
      strategy: memoryStore<"book" | "ahead" | "off">("book"),
      browserDownloads: memoryStore(true),
      browserStorage: memoryStore({ persistent: false, quotaBytes: null }),
      retry: Effect.void,
      removeKeptAudio: Effect.void,
      inspectBrowserStorage: Effect.void,
      keepBrowserStorage: Effect.void,
    });
    const reachability = Layer.succeed(Reachability, {
      offline: memoryStore(false),
      network: memoryStore("wifi" as const),
      downloadedText: memoryStore(null),
    });
    const registry = seededRegistry(Layer.mergeAll(downloads, reachability, speaking));
    const { seen, host, act, render, unmount } = await mount(registry, <OfflinePanelConnector />);
    assert.equal(watchers, 1);

    const before = seen.commits;
    await act(() => {
      for (let i = 1; i <= 200; i++) progress.set(at(i));
    });
    assert.equal(seen.commits, before + 1);
    assert.match(host.textContent ?? "", /200\/1000 ch · 20%/);

    // The same numbers in a new object are no news.
    await act(() => {
      for (let i = 0; i < 200; i++) progress.set(at(200));
    });
    assert.equal(seen.commits, before + 1);

    // Leaving the page stops the measuring and keeps the last numbers.
    await render(<OfflinePanelConnector visible={false} />);
    await new Promise((resolve) => setTimeout(resolve, 5));
    assert.equal(watchers, 0);
    assert.match(host.textContent ?? "", /200\/1000/);
    await unmount();
  }));
