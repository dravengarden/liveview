// Measures the offline library for the storage gauge.

import { memoryStore, type ReadableStore } from "@/_store/store.domain.ts";
import type {
  DownloadProgress,
  DownloadTrouble,
  LibrarySize,
  NetworkClass,
  StoredContent,
} from "./downloads.domain.ts";
import { keepUnchanged } from "./keep-unchanged.ts";

const MEASURE_MS = 2_000;
// The gauge refreshes often, but planning a fill pass is only worth it every
// few measurements: the replica pump is single-flight and skips what it has.
const FILL_MS = 10_000;
const SPEED_WINDOW_MS = 10_000;
const SPEED_MIN_WINDOW_MS = 2_000;

export interface DownloadSources {
  readonly content: () => Promise<StoredContent>;
  readonly audio: () => Promise<{ readonly usedBytes: number; readonly cachedCount: number }>;
  readonly trouble: () => DownloadTrouble | null;
  readonly keptAudioBytes: () => Promise<number>;
  readonly librarySize: () => Promise<LibrarySize>;
  readonly network: () => NetworkClass;
  /** Calls back once at subscription and then on every change. */
  readonly onNetwork: (listener: () => void) => () => void;
  /** Continue downloading missing content, if the policy allows it. */
  readonly fill: () => Promise<void>;
  readonly rememberedAudioBytes: number;
  readonly rememberAudioBytes: (bytes: number) => void;
}

export function createDownloadMonitor(sources: DownloadSources): {
  readonly progress: ReadableStore<DownloadProgress>;
  readonly watch: () => () => void;
} {
  const progress = memoryStore<DownloadProgress>({
    content: null,
    audio: null,
    library: null,
    rememberedAudioBytes: sources.rememberedAudioBytes,
    speed: null,
    trouble: null,
    keptAudioBytes: 0,
  });
  let samples: { readonly at: number; readonly used: number }[] = [];
  let lastFillAt = 0;

  /** One notification per measurement, and none when nothing moved. */
  function publish(change: Partial<DownloadProgress>): void {
    progress.set((prev) => keepUnchanged(prev, { ...prev, ...change }));
  }

  function measureSpeed(used: number): number | null {
    const now = Date.now();
    samples.push({ at: now, used });
    samples = samples.filter((sample, i) =>
      i === samples.length - 1 || now - sample.at <= SPEED_WINDOW_MS
    );
    const first = samples[0];
    if (!first || now - first.at < SPEED_MIN_WINDOW_MS) return null;
    return Math.max(0, (used - first.used) / ((now - first.at) / 1000));
  }

  async function measure(): Promise<void> {
    // A failed read keeps the last known numbers.
    const content = await sources.content().catch(() => null);
    if (content) publish({ content });
    const audio = await sources.audio().catch(() => null);
    if (audio) {
      publish({
        audio: { ...audio, network: sources.network() },
        speed: measureSpeed(audio.usedBytes),
      });
    }
    const keptAudioBytes = await sources.keptAudioBytes().catch(() => null);
    publish({ trouble: sources.trouble(), ...keptAudioBytes === null ? {} : { keptAudioBytes } });
    const now = Date.now();
    if (content && content.cached < content.total && now - lastFillAt >= FILL_MS) {
      lastFillAt = now;
      void sources.fill();
    }
  }

  async function readLibrarySize(): Promise<void> {
    const library = await sources.librarySize().catch(() => null);
    if (!library) return; // Offline: the remembered size has to do.
    publish({ library });
    if (library.audioBytes > 0) sources.rememberAudioBytes(library.audioBytes);
  }

  return {
    progress,
    watch() {
      samples = [];
      const stopNetwork = sources.onNetwork(() => void measure());
      void readLibrarySize();
      void measure();
      const timer = setInterval(() => void measure(), MEASURE_MS);
      return () => {
        stopNetwork();
        clearInterval(timer);
      };
    },
  };
}
