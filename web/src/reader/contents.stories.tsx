import { composeFixtures, scene, scriptPlay, step } from "@construct/core";
import type { StoryContext } from "@construct/react/story";
import { Verbose } from "@/i18n/i18n.fixtures.ts";
import preview from "../../.construct/preview.tsx";
import { ContentsConnector } from "./contents.connector.tsx";
import {
  AudioInTheMaking,
  AudioNotMade,
  AudioOff,
  AudioRequested,
  EmptyContents,
  HugeContents,
  OfflineContents,
  PlayingContents,
  ShortContents,
} from "./reader.fixtures.ts";

const meta = preview.meta({
  title: "Reader/Contents",
  component: ContentsConnector,
  args: {
    visible: true,
    persistent: true,
    onSelected: () => undefined,
  },
  decorators: [(Story) => (
    <div style={{ height: "100dvh", maxWidth: 360, display: "flex", flexDirection: "column" }}>
      <Story />
    </div>
  )],
});
export default meta;

export const Short = meta.story({
  ...scene({ fixtureName: "short", fixtures: ShortContents }),
});
export const Playing = meta.story({
  ...scene({ fixtureName: "playing", fixtures: PlayingContents }),
});
export const Offline = meta.story({
  ...scene({ fixtureName: "offline", fixtures: OfflineContents }),
});
export const WithoutAudio = meta.story({
  ...scene({ fixtureName: "audio-off", fixtures: AudioOff }),
});
export const RequestedAudio = meta.story({
  ...scene({ fixtureName: "audio-requested", fixtures: AudioRequested }),
});
export const MakingAudio = meta.story({
  ...scene({ fixtureName: "audio-making", fixtures: AudioInTheMaking }),
});
export const AudioFailed = meta.story({
  ...scene({ fixtureName: "audio-failed", fixtures: AudioNotMade }),
});
export const Empty = meta.story({
  ...scene({ fixtureName: "empty", fixtures: EmptyContents }),
});
export const Huge = meta.story({
  ...scene({ fixtureName: "huge", fixtures: HugeContents }),
});
export const AllOpen = meta.story({
  ...scene({ fixtureName: "all-open", fixtures: ShortContents }),
  play: scriptPlay<StoryContext>(
    step("open every folder", async ({ canvas, userEvent }) => {
      await userEvent.click(canvas.getByRole("button", { name: "Expand all" }));
    }),
  ),
});
export const LongLabels = meta.story({
  ...scene({ fixtureName: "verbose", fixtures: composeFixtures([PlayingContents, Verbose]) }),
});
