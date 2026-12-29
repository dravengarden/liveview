import { mergeFixtures, scene } from "@construct/core";
import { Verbose } from "@/i18n/i18n.fixtures.ts";
import preview from "../../.construct/preview.tsx";
import { NowPlayingRowConnector, SpatialPlaybackPreviewConnector } from "./now-playing.connector.tsx";
import {
  alternatives,
  Buffering,
  failures,
  Huge,
  Nothing,
  Paused,
  Playing,
} from "./playback.fixtures.ts";
import { ShelfCardArtworkConnector } from "./shelf-artwork.connector.tsx";

const meta = preview.meta({ title: "Playback/Now playing" });
export default meta;

const nothing = (): void => undefined;

export const Row = meta.story({
  ...scene({ fixtureName: "playing", fixtures: Playing, alternatives, failures }),
  render: () => <NowPlayingRowConnector hidden={false} onGoTo={nothing} />,
});
export const RowEmpty = meta.story({
  ...scene({ fixtureName: "nothing", fixtures: Nothing }),
  tags: ["scene", "renders-nothing"],
  render: () => <NowPlayingRowConnector hidden={false} onGoTo={nothing} />,
});
export const RowHuge = meta.story({
  ...scene({ fixtureName: "huge", fixtures: Huge }),
  render: () => <NowPlayingRowConnector hidden={false} onGoTo={nothing} />,
});
export const RowBuffering = meta.story({
  ...scene({ fixtureName: "buffering", fixtures: Buffering }),
  render: () => <NowPlayingRowConnector hidden={false} onGoTo={nothing} />,
});
export const RowVerbose = meta.story({
  ...scene({ fixtureName: "verbose-playing", fixtures: mergeFixtures(Playing, Verbose) }),
  render: () => <NowPlayingRowConnector hidden={false} onGoTo={nothing} />,
});

/** A wide screen shows the rail only while nothing is loaded. */
export const Rail = meta.story({
  ...scene({ fixtureName: "playing", fixtures: Playing, alternatives, failures }),
  render: () => <SpatialPlaybackPreviewConnector onStartCurrent={nothing} />,
});
export const RailReady = meta.story({
  ...scene({ fixtureName: "nothing", fixtures: Nothing }),
  render: () => <SpatialPlaybackPreviewConnector onStartCurrent={nothing} />,
});
export const RailPaused = meta.story({
  ...scene({ fixtureName: "paused", fixtures: Paused }),
  render: () => <SpatialPlaybackPreviewConnector onStartCurrent={nothing} />,
});
export const RailLoading = meta.story({
  ...scene({ fixtureName: "buffering", fixtures: Buffering }),
  render: () => <SpatialPlaybackPreviewConnector onStartCurrent={nothing} />,
});

export const ShelfArtwork = meta.story({
  ...scene({ fixtureName: "playing", fixtures: Playing }),
  render: () => <ShelfCardArtworkConnector slug="tide" hasBackdrop />,
});
