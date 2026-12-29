import { mergeFixtures, scene, scriptPlay, seed, step } from "@construct/core";
import type { StoryContext } from "@construct/react/story";
import { Verbose } from "@/i18n/i18n.fixtures.ts";
import preview from "../../.construct/preview.tsx";
import { CLOSED_SHEET, type PlaybackSheetState } from "./playback-sheet.domain.ts";
import {
  alternatives,
  Buffering,
  failures,
  Generating,
  Huge,
  MakingAudio,
  Nothing,
  Paused,
  Playing,
  Queued,
  SleepArmed,
} from "./playback.fixtures.ts";
import { playbackSheet } from "./playback.model.ts";
import {
  AudiobookPlayerConnector,
  PlaybackBarConnector,
  PlaybackSheetConnector,
} from "./transport.connector.tsx";

const meta = preview.meta({ title: "Playback/Transport" });
export default meta;

const nothing = (): void => undefined;
const following = { following: true, onToggle: nothing };
const opened = (state: Partial<PlaybackSheetState> = {}) => [
  seed(playbackSheet, { ...CLOSED_SHEET, open: true, ...state }),
];
const inSettings = opened({ settingsOpen: true });

export const ReadAlong = meta.story({
  ...scene({ fixtureName: "playing", fixtures: Playing, alternatives, failures }),
  render: () => <AudiobookPlayerConnector contentMaxWidth={16} lineHeight={1.8} />,
});
export const ReadAlongEmpty = meta.story({
  ...scene({ fixtureName: "nothing", fixtures: Nothing }),
  render: () => <AudiobookPlayerConnector contentMaxWidth={16} lineHeight={1.8} />,
});
export const ReadAlongHuge = meta.story({
  ...scene({ fixtureName: "huge", fixtures: Huge }),
  render: () => <AudiobookPlayerConnector contentMaxWidth={16} lineHeight={1.8} />,
});
export const ReadAlongBuffering = meta.story({
  ...scene({ fixtureName: "buffering", fixtures: Buffering }),
  render: () => <AudiobookPlayerConnector contentMaxWidth={16} lineHeight={1.8} />,
});
export const ReadAlongWithoutTranscript = meta.story({
  ...scene({ fixtureName: "transcript-unavailable", fixtures: failures["transcript-unavailable"] }),
  render: () => <AudiobookPlayerConnector contentMaxWidth={16} lineHeight={1.8} />,
});
export const ReadAlongFailed = meta.story({
  ...scene({ fixtureName: "media-failed", fixtures: failures["media-failed"] }),
  render: () => <AudiobookPlayerConnector contentMaxWidth={16} lineHeight={1.8} />,
});

export const Bar = meta.story({
  ...scene({ fixtureName: "playing", fixtures: Playing, alternatives, failures }),
  render: () => <PlaybackBarConnector />,
});
export const BarSleepArmed = meta.story({
  ...scene({ fixtureName: "sleep-armed", fixtures: SleepArmed }),
  render: () => <PlaybackBarConnector />,
});
export const BarQueued = meta.story({
  ...scene({ fixtureName: "queued", fixtures: Queued }),
  render: () => <PlaybackBarConnector />,
});
export const BarFailed = meta.story({
  ...scene({ fixtureName: "synthesis-failed", fixtures: failures["synthesis-failed"] }),
  render: () => <PlaybackBarConnector />,
});
export const ResumeFollowing = meta.story({
  ...scene({ fixtureName: "playing", fixtures: Playing, alternatives, failures }),
  render: () => <PlaybackBarConnector compact follow={{ ...following, following: false }} />,
});
export const CompactBar = meta.story({
  ...scene({ fixtureName: "playing", fixtures: Playing, alternatives, failures }),
  render: () => <PlaybackBarConnector compact follow={following} />,
});

export const Sheet = meta.story({
  ...scene({ fixtureName: "playing", fixtures: Playing, atoms: opened(), alternatives, failures }),
  render: () => <PlaybackSheetConnector onGoToNowPlaying={nothing} />,
});
export const SheetPaused = meta.story({
  ...scene({ fixtureName: "paused", fixtures: Paused, atoms: opened() }),
  render: () => <PlaybackSheetConnector onGoToNowPlaying={nothing} />,
});
export const SheetMakingAudio = meta.story({
  ...scene({ fixtureName: "making-audio", fixtures: MakingAudio, atoms: opened() }),
  render: () => <PlaybackSheetConnector onGoToNowPlaying={nothing} />,
});
export const SheetHuge = meta.story({
  ...scene({ fixtureName: "huge", fixtures: Huge, atoms: opened() }),
  render: () => <PlaybackSheetConnector onGoToNowPlaying={nothing} />,
});
export const SheetGenerating = meta.story({
  ...scene({ fixtureName: "generating", fixtures: Generating, atoms: opened() }),
  render: () => <PlaybackSheetConnector onGoToNowPlaying={nothing} />,
});
export const SheetSynthesisFailed = meta.story({
  ...scene({
    fixtureName: "synthesis-failed",
    fixtures: failures["synthesis-failed"],
    atoms: opened(),
  }),
  render: () => <PlaybackSheetConnector onGoToNowPlaying={nothing} />,
});
export const SheetConfirmingStop = meta.story({
  ...scene({ fixtureName: "playing", fixtures: Playing, atoms: opened({ confirmingStop: true }) }),
  render: () => <PlaybackSheetConnector onGoToNowPlaying={nothing} />,
});
export const SheetVerbose = meta.story({
  ...scene({
    fixtureName: "verbose-playing",
    fixtures: mergeFixtures(Playing, Verbose),
    atoms: opened(),
  }),
  render: () => <PlaybackSheetConnector onGoToNowPlaying={nothing} />,
});

export const Settings = meta.story({
  ...scene({ fixtureName: "playing", fixtures: Playing, atoms: inSettings, alternatives, failures }),
  render: () => <PlaybackSheetConnector onGoToNowPlaying={nothing} />,
});
export const SettingsUnavailable = meta.story({
  ...scene({
    fixtureName: "policies-unavailable",
    fixtures: failures["policies-unavailable"],
    atoms: inSettings,
  }),
  render: () => <PlaybackSheetConnector onGoToNowPlaying={nothing} />,
});
export const SettingsSaveRefused = meta.story({
  ...scene({ fixtureName: "save-refused", fixtures: failures["save-refused"], atoms: inSettings }),
  render: () => <PlaybackSheetConnector onGoToNowPlaying={nothing} />,
  play: scriptPlay<StoryContext>(
    step("save a change the server refuses", async ({ canvasElement, userEvent }) => {
      // The sheet is a portal, outside the story's own element.
      const save = canvasElement.ownerDocument.querySelector("[data-testid='speech-save']");
      if (save) await userEvent.click(save);
    }),
  ),
});
