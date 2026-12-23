import { composeFixtures, scene, scriptPlay, step } from "@construct/core";
import type { StoryContext } from "@storybook/react";
import { Verbose } from "@/i18n/i18n.fixtures.ts";
import preview from "#storybook/preview.tsx";
import { ContentsConnector } from "./contents.connector.tsx";
import {
  EmptyContents,
  HUGE_CONTENTS,
  HugeContents,
  PlayingContents,
  SHORT_CONTENTS,
  ShortContents,
} from "./reader.fixtures.ts";

const meta = preview.meta({
  title: "Reader/Contents",
  component: ContentsConnector,
  args: {
    tree: SHORT_CONTENTS,
    visible: true,
    persistent: true,
    unavailable: undefined,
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
  args: { unavailable: (path) => path.includes("/hills/") },
  ...scene({ fixtureName: "offline", fixtures: ShortContents }),
});
export const Empty = meta.story({
  args: { tree: [] },
  ...scene({ fixtureName: "empty", fixtures: EmptyContents }),
});
export const Huge = meta.story({
  args: { tree: HUGE_CONTENTS },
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
