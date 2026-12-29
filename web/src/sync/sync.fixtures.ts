import { effectFixture, mergeFixtures, valueFixture } from "@construct/core";
import { Effect } from "effect";
import { memoryStore } from "@/_store/store.domain.ts";
import type { AudioPreloadStrategy } from "@/audio/preload.domain";
import type { DownloadCapabilities, DownloadProgress, NetworkClass } from "./downloads.domain.ts";
import { type BookAudioStatus, NOTHING_SYNCING, rollUp } from "./narration.domain.ts";
import {
  Downloads,
  LiveUpdates,
  Narration,
  Reachability,
  ReaderBuild,
  StorageDeclined,
} from "./sync.service.ts";

const GIB = 1_073_741_824;

// ── Narration ───────────────────────────────────────────────────────────────

const generating = (books: readonly BookAudioStatus[], prefetching = 0) =>
  valueFixture(Narration, {
    status: memoryStore({
      ...rollUp(books.map(({ slug, ...counts }) => ({ book_slug: slug, ...counts }))),
      prefetching,
    }),
    refresh: Effect.void,
    poll: Effect.void,
  });

/** The book the stories open. */
export const OPEN_BOOK = "the-pragmatic-reader";

export const Generating = generating([
  { slug: OPEN_BOOK, done: 7, total: 24, pending: 17, failed: 0 },
  { slug: "a-field-guide", done: 12, total: 12, pending: 0, failed: 0 },
  { slug: "city-of-tides", done: 3, total: 9, pending: 6, failed: 0 },
], 2);
export const Quiet = valueFixture(Narration, {
  status: memoryStore(NOTHING_SYNCING),
  refresh: Effect.void,
  poll: Effect.void,
});
export const HugeQueue = generating([
  { slug: OPEN_BOOK, done: 1_204, total: 12_480, pending: 11_276, failed: 0 },
  ...Array.from({ length: 80 }, (_, i) => ({
    slug: `volume-${i + 1}-of-a-very-long-series-title-that-cannot-fit-on-one-line`,
    done: i * 10,
    total: 1_000,
    pending: 1_000 - i * 10,
    failed: i % 7,
  })),
]);
export const ChaptersFailed = generating([
  { slug: OPEN_BOOK, done: 20, total: 24, pending: 1, failed: 3 },
  { slug: "city-of-tides", done: 0, total: 9, pending: 0, failed: 9 },
]);

// ── Downloads ───────────────────────────────────────────────────────────────

const SHELL: DownloadCapabilities = {
  downloads: true,
  inBrowser: false,
  browserAudio: false,
  installed: false,
  canKeepStorage: false,
};
const BROWSER: DownloadCapabilities = {
  downloads: true,
  inBrowser: true,
  browserAudio: true,
  installed: true,
  canKeepStorage: true,
};

const content = { cached: 900, total: 900, cachedBytes: 0.12 * GIB, totalBytes: 0.12 * GIB };
const downloading: DownloadProgress = {
  content,
  audio: { usedBytes: 4.2 * GIB, cachedCount: 412, network: "wifi" },
  library: { audioBytes: 9 * GIB, audioCount: 940, textBytes: 0.12 * GIB },
  rememberedAudioBytes: 9 * GIB,
  speed: 3_400_000,
  trouble: null,
  keptAudioBytes: 0,
};
const unknown: DownloadProgress = {
  content: null,
  audio: null,
  library: null,
  rememberedAudioBytes: 0,
  speed: null,
  trouble: null,
  keptAudioBytes: 0,
};

/** The preferences work, and start afresh in every Frame. */
const library = (progress: DownloadProgress, options: {
  readonly capabilities?: DownloadCapabilities;
  readonly capGb?: number;
  readonly wifiOnly?: boolean;
  readonly keeps?: boolean;
} = {}) =>
  effectFixture(
    Downloads,
    Effect.sync(() => {
      const stored = memoryStore(progress);
      const browserStorage = memoryStore({ persistent: false, quotaBytes: 48 * GIB });
      return {
        capabilities: memoryStore(options.capabilities ?? SHELL),
        progress: stored,
        watch: Effect.void,
        capGb: memoryStore(options.capGb ?? 20),
        wifiOnly: memoryStore(options.wifiOnly ?? false),
        strategy: memoryStore<AudioPreloadStrategy>("book"),
        browserDownloads: memoryStore(true),
        browserStorage,
        retry: Effect.sync(() => stored.set((prev) => ({ ...prev, trouble: null }))),
        removeKeptAudio: Effect.sync(() => stored.set((prev) => ({ ...prev, keptAudioBytes: 0 }))),
        inspectBrowserStorage: Effect.void,
        keepBrowserStorage: options.keeps === false
          ? Effect.fail(new StorageDeclined())
          : Effect.sync(() => browserStorage.set((prev) => ({ ...prev, persistent: true }))),
      };
    }),
  );

const reaching = (network: NetworkClass) =>
  valueFixture(Reachability, {
    offline: memoryStore(network === "none"),
    network: memoryStore(network),
    downloadedText: memoryStore<ReadonlySet<string> | null>(network === "none" ? new Set() : null),
  });

export const Downloading = mergeFixtures(library(downloading), reaching("wifi"));
export const NothingStored = mergeFixtures(library(unknown), reaching("unknown"));
export const InBrowser = mergeFixtures(
  library(downloading, { capabilities: BROWSER }),
  reaching("unknown"),
);
/** A browser tab without the audio format, whose storage stays evictable. */
export const LimitedBrowser = mergeFixtures(
  library({ ...downloading, speed: null }, {
    capabilities: { ...BROWSER, browserAudio: false, installed: false },
    keeps: false,
  }),
  reaching("unknown"),
);
export const HugeLibrary = mergeFixtures(
  library({
    content: { cached: 184_002, total: 260_114, cachedBytes: 3.8 * GIB, totalBytes: 6.1 * GIB },
    audio: { usedBytes: 41.7 * GIB, cachedCount: 98_231, network: "wifi" },
    library: { audioBytes: 980 * GIB, audioCount: 1_204_551, textBytes: 6.1 * GIB },
    rememberedAudioBytes: 980 * GIB,
    speed: 88_000_000,
    trouble: null,
    keptAudioBytes: 0,
  }, { capGb: 50 }),
  reaching("wifi"),
);
/** Offline at launch: the server's totals are unknown. */
export const OfflineLibrary = mergeFixtures(
  library({
    ...downloading,
    audio: { usedBytes: 4.2 * GIB, cachedCount: 412, network: "none" },
    library: null,
    speed: null,
  }, { wifiOnly: true }),
  reaching("none"),
);
export const StorageFull = mergeFixtures(
  library({
    ...downloading,
    audio: { usedBytes: 4.88 * GIB, cachedCount: 478, network: "wifi" },
    speed: 0,
    trouble: "full",
    keptAudioBytes: 0.3 * GIB,
  }, { capGb: 5 }),
  reaching("wifi"),
);
/** Some downloads failed, and the device tries them again later. */
export const DownloadsFailing = mergeFixtures(
  library({ ...downloading, speed: 0, trouble: "failing" }),
  reaching("wifi"),
);
export const EverythingStored = mergeFixtures(
  library({
    ...downloading,
    audio: { usedBytes: 8.7 * GIB, cachedCount: 940, network: "wifi" },
    speed: 0,
  }),
  reaching("wifi"),
);

// ── The running build ───────────────────────────────────────────────────────

export const Build = valueFixture(ReaderBuild, { id: "Dq3xK9_a", watchForUpdates: Effect.void });

// ── What the app keeps running ──────────────────────────────────────────────

/** No server pushes. */
export const Undisturbed = valueFixture(LiveUpdates, { open: () => () => undefined });
