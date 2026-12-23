// Progress advances while the reader scrolls. A value in `sx` becomes a new CSS
// rule each time, and WebKit answers a new rule by restyling the whole document:
// 130 ms per clock tick over a long chapter. The value belongs in `style`.

import { test } from "bun:test";
import assert from "node:assert/strict";
import type { ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { NowPlayingRowView } from "./playback/now-playing-row.view.tsx";
import { DownloadGaugeView } from "./settings/offline-panel.view.tsx";
import { SyncStripView } from "./sync/sync-strip.view.tsx";
import { ProgressFilament } from "./ui/ProgressFilament.view.tsx";

const noop = (): void => {};
const surfaces: Record<string, (pct: number) => ReactElement> = {
  "read-aloud transport": (pct) => (
    <ProgressFilament position={pct} duration={100} valueText={`${pct}`} />
  ),
  "sync strip": (pct) => (
    <SyncStripView
      label="Syncing"
      detailsLabel="Details"
      progress={{ count: `${pct}/100`, pct }}
      docked
      onOpen={noop}
    />
  ),
  "download gauge": (pct) => (
    <DownloadGaugeView
      label="Downloads"
      usage={`${pct}`}
      breakdown=""
      speed={undefined}
      usedPct={pct}
      targetPct={pct + 10}
      tone="normal"
    />
  ),
  "now playing row": (pct) => (
    <NowPlayingRowView
      cover={null}
      chapterLabel="Chapter"
      bookLabel="Book"
      percent={pct}
      active
      loading={false}
      labels={{ region: "Playing", goTo: "Go", toggle: "Pause", controls: "Controls" }}
      onGoTo={noop}
      onToggle={noop}
      onOpenControls={noop}
    />
  ),
};

const classes = (element: ReactElement): string[] =>
  renderToStaticMarkup(element).match(/class="[^"]*"/g) ?? [];

for (const [name, at] of Object.entries(surfaces)) {
  test(`${name}: progress adds no CSS rule`, () => {
    assert.ok(renderToStaticMarkup(at(41)).includes("width:41%"));
    assert.ok(classes(at(41)).length > 0);
    assert.deepEqual(classes(at(41)), classes(at(73)));
  });
}
