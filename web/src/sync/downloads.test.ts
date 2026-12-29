import { test } from "bun:test";
import assert from "node:assert/strict";
import { withDocument } from "@/testing/dom.ts";
import { createBrowserStorage } from "./browser-storage.ts";
import { createDownloadMonitor, type DownloadSources } from "./download-monitor.ts";
import {
  capDeletesDownloads,
  downloadGauge,
  type DownloadProgress,
  formatBytes,
  formatSpeed,
} from "./downloads.domain.ts";
import { preferenceStores } from "./preference-store.ts";
import { readerBuildId } from "./reader-build.ts";

const GIB = 1_073_741_824;
const policy = { capGb: 10, wifiOnly: false, storesAudio: true, paused: false };
const progress = (change: Partial<DownloadProgress> = {}): DownloadProgress => ({
  content: { cached: 10, total: 10, cachedBytes: GIB, totalBytes: GIB },
  audio: { usedBytes: 2 * GIB, cachedCount: 20, network: "cell" },
  library: { audioBytes: 4 * GIB, audioCount: 40, textBytes: GIB },
  rememberedAudioBytes: 0,
  speed: null,
  trouble: null,
  keptAudioBytes: 0,
  ...change,
});

test("the gauge shows what is stored against the limit, and the library as its target", () => {
  const gauge = downloadGauge(progress(), policy);
  assert.equal(gauge.usedBytes, 3 * GIB);
  assert.equal(gauge.usedPct, 30);
  assert.equal(gauge.targetPct, 50);
  assert.deepEqual(gauge.chapters, { done: 20, total: 40, pct: 50 });
  assert.equal(gauge.complete, false);
});

test("a download is claimed only while bytes move and nothing blocks it", () => {
  const speed = (change: Partial<DownloadProgress>, wifiOnly = false) =>
    downloadGauge(progress(change), { ...policy, wifiOnly }).speed;
  assert.equal(speed({ speed: 500 }), 500);
  assert.equal(speed({ speed: 0 }), undefined);
  assert.equal(speed({ speed: null }), undefined);
  assert.equal(speed({ speed: 500 }, true), undefined);
});

test("waiting for Wi-Fi needs the restriction, a measured network and enabled downloads", () => {
  const waits = (change: object, state = progress()) =>
    downloadGauge(state, { ...policy, wifiOnly: true, ...change }).waitingForWifi;
  assert.equal(waits({}), true);
  assert.equal(waits({ wifiOnly: false }), false);
  assert.equal(waits({ paused: true }), false);
  assert.equal(waits({ storesAudio: false }), false);
  assert.equal(waits({}, progress({ audio: null })), false);
});

test("completion counts chapters and never exceeds the library", () => {
  const orphans = progress({ audio: { usedBytes: GIB, cachedCount: 43, network: "wifi" } });
  assert.deepEqual(downloadGauge(orphans, policy).chapters, { done: 40, total: 40, pct: 100 });
  assert.equal(downloadGauge(orphans, policy).complete, true);
  // Offline the library size is unknown, so nothing is claimed.
  const offline = downloadGauge({ ...orphans, library: null, rememberedAudioBytes: 7 * GIB }, policy);
  assert.equal(offline.complete, false);
  assert.equal(offline.chapters, undefined);
  assert.equal(offline.targetPct, 80);
});

test("sizes, speeds and the limit warning read as before", () => {
  assert.equal(formatBytes(1.25 * GIB), "1.3 GB");
  assert.equal(formatBytes(3_145_728), "3 MB");
  assert.equal(formatSpeed(2_621_440), "2.5 MB/s");
  assert.equal(formatSpeed(10), "1 KB/s");
  assert.equal(capDeletesDownloads(2, 3 * GIB), true);
  assert.equal(capDeletesDownloads(3, 3 * GIB), false);
});

/** Sources whose numbers the test moves, with the calls it counts. */
function fakeSources() {
  const state = { used: 0, cached: 5, offline: false };
  const calls = { fill: 0, remembered: 0, networkStops: 0 };
  const sources: DownloadSources = {
    content: async () => ({ cached: state.cached, total: 10, cachedBytes: 1, totalBytes: 2 }),
    audio: async () => ({ usedBytes: state.used, cachedCount: 1 }),
    trouble: () => null,
    keptAudioBytes: async () => 0,
    librarySize: async () => {
      if (state.offline) throw new Error("offline");
      return { audioBytes: 100, audioCount: 4, textBytes: 2 };
    },
    network: () => "wifi",
    onNetwork: () => () => calls.networkStops++,
    fill: async () => void calls.fill++,
    rememberedAudioBytes: 70,
    rememberAudioBytes: (bytes) => {
      calls.remembered = bytes;
    },
  };
  return { state, calls, sources };
}

/** Run a test on a clock that moves only when told. */
async function withClock(run: (advance: (ms: number) => Promise<void>) => Promise<void>) {
  const { setInterval, clearInterval } = globalThis;
  const dateNow = Date.now;
  let now = 1_000_000;
  let nextId = 1;
  const timers = new Map<number, { due: number; readonly every: number; readonly run: () => void }>();
  Object.assign(globalThis, {
    setInterval: (tick: () => void, every: number) => {
      timers.set(nextId, { due: now + every, every, run: tick });
      return nextId++;
    },
    clearInterval: (id: number) => timers.delete(id),
  });
  Date.now = () => now;
  try {
    await run(async (ms) => {
      now += ms;
      for (const timer of timers.values()) {
        for (; timer.due <= now; timer.due += timer.every) timer.run();
      }
      for (let i = 0; i < 20; i++) await Promise.resolve();
    });
  } finally {
    Object.assign(globalThis, { setInterval, clearInterval });
    Date.now = dateNow;
  }
}

test("the monitor measures only while watched, and stays quiet when nothing moved", () =>
  withClock(async (advance) => {
    const { state, calls, sources } = fakeSources();
    const monitor = createDownloadMonitor(sources);
    let notifications = 0;
    monitor.progress.subscribe(() => notifications++);
    await advance(60_000);
    assert.equal(monitor.progress.get().content, null);

    const stop = monitor.watch();
    await advance(0);
    assert.equal(calls.remembered, 100);
    await advance(2_000);
    await advance(2_000);
    const settled = notifications;
    for (let i = 0; i < 10; i++) await advance(2_000);
    assert.equal(notifications, settled);

    state.used = 20_000;
    await advance(2_000);
    assert.equal(monitor.progress.get().speed, 2_000);
    // Filling is planned far less often than measuring.
    assert.ok(calls.fill >= 2 && calls.fill <= 4, `${calls.fill} fills`);

    stop();
    const stopped = notifications;
    state.used = 90_000;
    await advance(60_000);
    assert.equal(notifications, stopped);
    assert.equal(calls.networkStops, 1);
  }));

test("offline the monitor keeps the remembered library size", () =>
  withClock(async (advance) => {
    const { state, sources } = fakeSources();
    state.offline = true;
    const monitor = createDownloadMonitor(sources);
    const stop = monitor.watch();
    await advance(0);
    assert.equal(monitor.progress.get().library, null);
    assert.equal(monitor.progress.get().rememberedAudioBytes, 70);
    assert.equal(monitor.progress.get().audio?.cachedCount, 1);
    stop();
  }));

test("a preference store reads its one owner, also after a write from elsewhere", () => {
  let owner = 20;
  const { store, reread } = preferenceStores();
  const cap = store(() => owner, (next) => {
    owner = next;
  });
  const seen: number[] = [];
  const stop = cap.subscribe(() => seen.push(cap.get()));
  cap.set(5);
  cap.set((prev) => prev * 2);
  owner = 50;
  reread();
  stop();
  cap.set(2);
  assert.deepEqual(seen, [5, 10, 50]);
  assert.equal(owner, 2);
});

test("browser storage reports the grant, the quota and an engine without either", async () => {
  const granted = createBrowserStorage(() => ({
    persisted: async () => false,
    estimate: async () => ({ quota: 1_000 }),
    persist: async () => true,
  }));
  granted.inspect();
  await new Promise((resolve) => setTimeout(resolve));
  assert.deepEqual(granted.state.get(), { persistent: false, quotaBytes: 1_000 });
  assert.equal(await granted.keep(), true);
  assert.deepEqual(granted.state.get(), { persistent: true, quotaBytes: 1_000 });

  const missing = createBrowserStorage(() => undefined);
  missing.inspect();
  assert.equal(await missing.keep(), false);
  assert.deepEqual(missing.state.get(), { persistent: false, quotaBytes: null });
});

test("the build id is the entry chunk's hash", () => {
  assert.equal(readerBuildId(["https://a/x.js", "https://a/assets/index-Dq3_x-9.js"]), "Dq3_x-9");
  assert.equal(readerBuildId(["https://a/src/main.tsx"]), "dev");
  assert.equal(readerBuildId([]), "dev");
});

test("this device's download preferences keep their storage keys and formats", () =>
  withDocument(async () => {
    localStorage.setItem("lv.offline.maxGB", "30");
    localStorage.setItem("lv.offline.wifiOnly", "1");
    localStorage.setItem("lv.offline.audioPreload", "ahead");
    localStorage.setItem("lv.offline.pwaEnabled", "0");
    localStorage.setItem("lv.offline.audioTotalBytes", "123");
    const { deviceDownloads } = await import("./device-downloads.ts");
    const downloads = deviceDownloads();
    assert.equal(downloads.capGb.get(), 30);
    assert.equal(downloads.wifiOnly.get(), true);
    assert.equal(downloads.strategy.get(), "ahead");
    assert.equal(downloads.browserDownloads.get(), false);
    assert.equal(downloads.progress.get().rememberedAudioBytes, 123);

    downloads.wifiOnly.set(false);
    assert.equal(localStorage.getItem("lv.offline.wifiOnly"), "0");
    localStorage.setItem("lv.offline.maxGB", "junk");
    assert.equal(downloads.capGb.get(), 20);
  }));
