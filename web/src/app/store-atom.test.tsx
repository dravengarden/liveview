import { test } from "bun:test";
import assert from "node:assert/strict";
import { RegistryContext, useAtomValue } from "@effect/atom-react";
import { Effect, Layer } from "effect";
import { memoryStore } from "@/_store/store.domain.ts";
import { useStore } from "@/_store/use-store.ts";
import type { MenuBarSettings, ThemeMode, ThemeVariant } from "@/types/settings.domain";
import { DevicePreferences } from "@/settings/settings.service.ts";
import { readingFont, readingLayout, theme } from "@/settings/settings.model.ts";
import { withDocument } from "@/testing/dom.ts";
import { seededRegistry } from "@/testing/registry.ts";

const preferences = () => ({
  readingLayout: memoryStore<MenuBarSettings>({ contentMaxWidth: 16, lineHeight: 1.8, fontScale: 1 }),
  readingFont: memoryStore("lora"),
  themeVariant: memoryStore<ThemeVariant>("warm"),
  themeMode: memoryStore<ThemeMode>("auto"),
  contentsCollapsed: memoryStore(false),
  systemDark: memoryStore(false),
});

test("a store-backed atom has its value on the first read and writes through to the store", () => {
  const service = preferences();
  const registry = seededRegistry(Layer.succeed(DevicePreferences, service));
  assert.equal(registry.get(readingFont), "lora");
  registry.set(readingFont, "inter");
  assert.equal(service.readingFont.get(), "inter");
  assert.equal(registry.get(readingFont), "inter");
  // A write that bypasses the atom is seen too: the store is the only truth.
  service.readingFont.set("system");
  assert.equal(registry.get(readingFont), "system");
});

test("a derived atom stays quiet while its result is unchanged", () => {
  const service = preferences();
  const registry = seededRegistry(Layer.succeed(DevicePreferences, service));
  const seen: string[] = [];
  registry.subscribe(theme, (value) => seen.push(value), { immediate: true });
  service.systemDark.set(true);
  service.themeMode.set("dark");
  service.systemDark.set(false);
  assert.deepEqual(seen, ["sepia", "night"]);
});

test("a missing service or a late layer fails the read instead of showing a default", () => {
  assert.throws(
    () => seededRegistry(Layer.empty).get(readingFont),
    (error: { cause?: { reasons?: { error?: { _tag?: string } }[] } }) =>
      error.cause?.reasons?.[0]?.error?._tag === "MissingService",
  );
  const late = Layer.effect(
    DevicePreferences,
    Effect.promise(async () => preferences()),
  );
  assert.throws(() => seededRegistry(late).get(readingFont), /acquire its layer synchronously/);
});

test("code on the store and code on the atom update in one commit, without tearing", () =>
  withDocument(async () => {
    const { act, Profiler } = await import("react");
    const { createRoot } = await import("react-dom/client");
    const service = preferences();
    const registry = seededRegistry(Layer.succeed(DevicePreferences, service));
    const pairs: string[] = [];
    let commits = 0;
    const seen = { legacy: 0, migrated: 0 };
    function Legacy() {
      seen.legacy = useStore(service.readingLayout).lineHeight;
      return null;
    }
    function Migrated() {
      seen.migrated = useAtomValue(readingLayout).lineHeight;
      return null;
    }
    const root = createRoot(document.createElement("div"));
    await act(async () =>
      root.render(
        <RegistryContext.Provider value={registry}>
          <Profiler
            id="both"
            onRender={() => {
              commits++;
              pairs.push(`${seen.legacy}/${seen.migrated}`);
            }}
          >
            <Legacy />
            <Migrated />
          </Profiler>
        </RegistryContext.Provider>,
      )
    );
    await act(async () => service.readingLayout.set((prev) => ({ ...prev, lineHeight: 2 })));
    // Another axis of the same service wakes neither of them.
    await act(async () => service.themeMode.set("dark"));
    assert.deepEqual(pairs, ["1.8/1.8", "2/2"]);
    assert.equal(commits, 2);
    await act(async () => root.unmount());
  }));
