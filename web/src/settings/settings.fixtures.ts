import { effectFixture, mergeFixtures, valueFixture } from "@construct/core";
import { Effect } from "effect";
import { memoryStore } from "@/_store/store.domain.ts";
import { SleepDefault } from "@/playback/playback.service.ts";
import type { ThemeMode, ThemeVariant } from "@/types/settings.domain";
import { DEFAULT_READING_LAYOUT, type NarrationQueueStatus } from "./settings.domain.ts";
import {
  DevicePreferences,
  NarrationQueue,
  NarrationQueueFailed,
  PageStyle,
} from "./settings.service.ts";

/** Working preferences that start afresh in every Frame. */
export const Preferences = effectFixture(
  DevicePreferences,
  Effect.sync(() => ({
    readingLayout: memoryStore(DEFAULT_READING_LAYOUT),
    readingFont: memoryStore("inter"),
    themeVariant: memoryStore<ThemeVariant>("classic"),
    themeMode: memoryStore<ThemeMode>("auto"),
    contentsCollapsed: memoryStore(false),
    systemDark: memoryStore(false),
  })),
);
/** Values an older version stored, which no longer match a preset. */
const LegacyPreferences = effectFixture(
  DevicePreferences,
  Effect.sync(() => ({
    readingLayout: memoryStore({ contentMaxWidth: 27, lineHeight: 1.72, fontScale: 1.9 }),
    readingFont: memoryStore("a-font-that-was-removed"),
    themeVariant: memoryStore<ThemeVariant>("warm"),
    themeMode: memoryStore<ThemeMode>("dark"),
    contentsCollapsed: memoryStore(false),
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

const QueueRunning = queue({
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

/** The sleep timer the settings offer; it belongs to playback. */
const Sleep = effectFixture(SleepDefault, Effect.sync(() => ({ minutes: memoryStore(0) })));

export const Normal = mergeFixtures(mergeFixtures(Preferences, QueueRunning), Sleep);
export const Empty = mergeFixtures(mergeFixtures(Preferences, NoQueue), Sleep);
export const Huge = mergeFixtures(mergeFixtures(LegacyPreferences, HugeQueue), Sleep);
export const Failing = mergeFixtures(mergeFixtures(Preferences, QueueUnreachable), Sleep);

/** Leaves the document around the scene as it is. */
export const FixedPageStyle = valueFixture(PageStyle, {
  showTheme: () => undefined,
  showFont: () => undefined,
  start: () => () => undefined,
});

const choosing = (variant: ThemeVariant, mode: ThemeMode, systemDark = false) =>
  valueFixture(DevicePreferences, {
    readingLayout: memoryStore(DEFAULT_READING_LAYOUT),
    readingFont: memoryStore("inter"),
    themeVariant: memoryStore(variant),
    themeMode: memoryStore(mode),
    contentsCollapsed: memoryStore(false),
    systemDark: memoryStore(systemDark),
  });
export const ClassicLight = choosing("classic", "light");
export const ClassicDark = choosing("classic", "dark");
export const WarmLight = choosing("warm", "light");
export const WarmDark = choosing("warm", "dark");
/** No choice made: the operating system decides. */
export const FollowingSystem = choosing("classic", "auto", true);
