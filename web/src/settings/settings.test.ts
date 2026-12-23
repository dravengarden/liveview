import { test } from "bun:test";
import assert from "node:assert/strict";
import { Effect, Layer, Option } from "effect";
import { AsyncResult } from "effect/reactivity";
import { memoryStore } from "@/_store/store.domain.ts";
import { withDocument } from "@/testing/dom.ts";
import { seededRegistry } from "@/testing/registry.ts";
import { devicePreferences } from "./device-preferences.ts";
import { createPageStyle } from "./page-style.ts";
import {
  DEFAULT_READING_LAYOUT,
  FONT_SCALE_PRESETS,
  legacyThemeAxes,
  LINE_HEIGHT_PRESETS,
  MARGIN_PRESETS,
  type NarrationQueueStatus,
  nearestPreset,
  parseThemeMode,
  resolveTheme,
  sanitizeReadingLayout,
} from "./settings.domain.ts";
import {
  contentsCollapsed,
  pageStyleSession,
  pauseNarration,
  readingFont,
  readingLayout,
  theme,
  themeMode,
  themeVariant,
} from "./settings.model.ts";
import {
  DevicePreferences,
  NarrationQueue,
  NarrationQueueFailed,
  PageStyle,
} from "./settings.service.ts";

test("an out-of-range stored layout snaps back to the default, axis by axis", () => {
  assert.deepEqual(sanitizeReadingLayout({ contentMaxWidth: 1000, fontScale: 1.2 }), {
    ...DEFAULT_READING_LAYOUT,
    fontScale: 1.2,
  });
});

test("theme axes resolve from legacy, unknown and system values", () => {
  assert.deepEqual(legacyThemeAxes("night"), { variant: "warm", mode: "dark" });
  assert.deepEqual(legacyThemeAxes(null), { variant: "classic", mode: "auto" });
  assert.equal(parseThemeMode("neon", "light"), "light");
  assert.equal(resolveTheme({ variant: "purple", mode: "auto" }, true), "plum");
  assert.equal(resolveTheme({ variant: "purple", mode: "light" }, true), "lavender");
});

test("stored preferences are there on the first read, in their original formats", () =>
  withDocument(async () => {
    localStorage.setItem("lv-font", "lora");
    localStorage.setItem("lv-settings", '{"contentMaxWidth":1000,"lineHeight":1.5}');
    localStorage.setItem("lv-theme", "sepia");
    const registry = seededRegistry(Layer.sync(DevicePreferences, devicePreferences));

    assert.equal(registry.get(theme), "sepia");
    assert.equal(registry.get(readingFont), "lora");
    assert.equal(registry.get(readingLayout).contentMaxWidth, DEFAULT_READING_LAYOUT.contentMaxWidth);
    assert.equal(registry.get(readingLayout).lineHeight, 1.5);

    registry.set(themeMode, "dark");
    registry.set(readingFont, "inter");
    assert.equal(registry.get(theme), "night");
    assert.equal(localStorage.getItem("lv-theme-mode"), "dark");
    assert.equal(localStorage.getItem("lv-font"), "inter");
  }));

test("the contents sidebar opens as it was left, and one window does not move another's", () =>
  withDocument(async () => {
    const key = "liveview-nav-collapsed";
    localStorage.setItem(key, "true");
    const registry = seededRegistry(Layer.sync(DevicePreferences, devicePreferences));
    const close = registry.mount(contentsCollapsed);
    assert.equal(registry.get(contentsCollapsed), true);
    registry.set(contentsCollapsed, false);
    assert.equal(registry.get(contentsCollapsed), false);
    assert.equal(localStorage.getItem(key), "false");

    // Another window collapses it: this one keeps what it shows, and the next
    // book it opens starts from the new choice.
    localStorage.setItem(key, "true");
    globalThis.dispatchEvent(new StorageEvent("storage", { key }));
    assert.equal(registry.get(contentsCollapsed), false);
    close();
    // The registry keeps an atom for a moment after its last reader left.
    await new Promise((resolve) => setTimeout(resolve, 900));
    assert.equal(registry.get(contentsCollapsed), true);
  }));

test("a stored layout value between two presets selects the nearest one", () => {
  assert.equal(nearestPreset(27, MARGIN_PRESETS), 24);
  assert.equal(nearestPreset(1.8, LINE_HEIGHT_PRESETS), 1.8);
  assert.equal(nearestPreset(1.9, FONT_SCALE_PRESETS), 1.25);
});

test("pausing the audio queue publishes the server's answer, or keeps the last one", () =>
  withDocument(async () => {
    const { createNarrationQueue } = await import("./narration-queue.ts");
    const queue = createNarrationQueue();
    const original = globalThis.fetch;
    const summary = { paused: true, total: 3, ready: 1, running: 0, waiting: 2, failed: 0 };
    const sent: unknown[] = [];
    try {
      globalThis.fetch = ((_url: string, init: RequestInit) => {
        sent.push(JSON.parse(String(init.body)));
        return Promise.resolve(new Response(JSON.stringify(summary)));
      }) as typeof fetch;
      await queue.setPaused(true);
      assert.deepEqual(sent, [{ paused: true }]);
      assert.deepEqual(queue.status.get(), summary);

      globalThis.fetch = (() =>
        Promise.resolve(new Response("queue is locked", { status: 409 }))) as unknown as typeof fetch;
      await assert.rejects(queue.setPaused(false), /queue is locked/);
      assert.deepEqual(queue.status.get(), summary);
    } finally {
      globalThis.fetch = original;
    }
  }));

test("a failed pause is reported with its reason and can be retried", () => {
  let attempts = 0;
  const registry = seededRegistry(Layer.succeed(NarrationQueue, {
    status: memoryStore<NarrationQueueStatus | null>(null),
    watch: Effect.void,
    setPaused: () =>
      ++attempts === 1
        ? Effect.fail(new NarrationQueueFailed({ message: "Error: queue is locked" }))
        : Effect.void,
  }));
  registry.mount(pauseNarration);
  registry.set(pauseNarration, true);
  const failed = registry.get(pauseNarration);
  assert.equal(Option.getOrUndefined(AsyncResult.error(failed))?.message, "Error: queue is locked");
  registry.set(pauseNarration, true);
  assert.ok(AsyncResult.isSuccess(registry.get(pauseNarration)));
});

test("the document follows the chosen theme and font, and gets its bar colour back on return", () =>
  withDocument(async () => {
    const layer = Layer.merge(
      Layer.sync(DevicePreferences, devicePreferences),
      Layer.sync(PageStyle, createPageStyle),
    );
    const registry = seededRegistry(layer);
    const root = document.documentElement;
    const barColours = () =>
      [...document.querySelectorAll('meta[name="theme-color"]')].map((m) => m.getAttribute("content"));
    registry.set(themeVariant, "warm");
    registry.set(themeMode, "light");
    const stop = registry.mount(pageStyleSession);
    assert.equal(root.getAttribute("data-theme"), "sepia");
    assert.equal(root.getAttribute("data-color-scheme"), "light");
    assert.equal(root.style.getPropertyValue("--lv-page-bg"), "#f3ecdf");
    assert.deepEqual(barColours(), ["#f7efe3"]);
    const font = root.style.getPropertyValue("--lv-reading-font");
    assert.ok(font);

    registry.set(themeMode, "dark");
    assert.equal(root.getAttribute("data-theme"), "night");
    assert.equal(root.style.colorScheme, "dark");
    const [night] = barColours();
    assert.notEqual(night, "#f7efe3");
    registry.set(readingFont, "lora");
    assert.notEqual(root.style.getPropertyValue("--lv-reading-font"), font);

    // iOS drops the runtime value while the app is in the background.
    document.querySelector('meta[name="theme-color"]')!.remove();
    window.dispatchEvent(new Event("pageshow"));
    assert.deepEqual(barColours(), [night]);
    stop();
    registry.dispose(); // While there is a document to stop listening to.
  }));
