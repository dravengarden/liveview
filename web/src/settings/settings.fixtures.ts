import { effectFixture, mergeFixtures } from "@construct/core";
import { Effect } from "effect";
import { memoryStore } from "@/_store/store.domain.ts";
import type { ThemeMode, ThemeVariant } from "@/types/settings.domain";
import { DEFAULT_READING_LAYOUT, type NarrationQueueStatus } from "./settings.domain.ts";
import { DevicePreferences, NarrationQueue, NarrationQueueFailed } from "./settings.service.ts";

/** Working preferences that start afresh in every Frame. */
export const Preferences = effectFixture(
  DevicePreferences,
  Effect.sync(() => ({
    readingLayout: memoryStore(DEFAULT_READING_LAYOUT),
    readingFont: memoryStore("inter"),
    themeVariant: memoryStore<ThemeVariant>("classic"),
    themeMode: memoryStore<ThemeMode>("auto"),
    systemDark: memoryStore(false),
  })),
);
/** Values an older version stored, which no longer match a preset. */
export const LegacyPreferences = effectFixture(
  DevicePreferences,
  Effect.sync(() => ({
    readingLayout: memoryStore({ contentMaxWidth: 27, lineHeight: 1.72, fontScale: 1.9 }),
    readingFont: memoryStore("a-font-that-was-removed"),
    themeVariant: memoryStore<ThemeVariant>("warm"),
    themeMode: memoryStore<ThemeMode>("dark"),
    systemDark: memoryStore(false),
  })),
);

const queue = (status: NarrationQueueStatus | null, failure?: string) =>
  effectFixture(
    NarrationQueue,
    Effect.sync(() => {
      const store = memoryStore(status);
      return {
        status: store,
        watch: Effect.void,
        setPaused: (paused: boolean) =>
          failure === undefined
            ? Effect.sync(() => store.set((prev) => prev && { ...prev, paused }))
            : Effect.fail(new NarrationQueueFailed({ message: failure })),
      };
    }),
  );

export const QueueRunning = queue({
  paused: false,
  total: 940,
  ready: 412,
  running: 2,
  waiting: 523,
  failed: 3,
});
export const NoQueue = queue(null);
export const HugeQueue = queue({
  paused: false,
  total: 1_204_551,
  ready: 98_231,
  running: 64,
  waiting: 1_102_250,
  failed: 4_006,
});
export const QueueUnreachable = queue(
  { paused: true, total: 940, ready: 412, running: 0, waiting: 525, failed: 3 },
  "TypeError: Failed to fetch",
);

export const Normal = mergeFixtures(Preferences, QueueRunning);
export const Empty = mergeFixtures(Preferences, NoQueue);
export const Huge = mergeFixtures(LegacyPreferences, HugeQueue);
export const Failing = mergeFixtures(Preferences, QueueUnreachable);
