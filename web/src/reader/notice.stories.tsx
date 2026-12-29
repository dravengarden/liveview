import { scene, scriptPlay, step } from "@construct/core";
import type { StoryContext } from "@construct/react/story";
import preview from "../../.construct/preview.tsx";
import { NoticeConnector } from "./notice.connector.tsx";
import { DownloadsRemoved, LongNotice, NoAudiobook, NoNotice, PositionSynced } from "./reader.fixtures.ts";

const meta = preview.meta({ title: "Reader/Notice", component: NoticeConnector });
export default meta;

export const Synced = meta.story({
  ...scene({ fixtureName: "synced", fixtures: PositionSynced }),
});
export const AudiobookMissing = meta.story({
  ...scene({ fixtureName: "no-audiobook", fixtures: NoAudiobook }),
});
export const Removed = meta.story({
  ...scene({ fixtureName: "downloads-removed", fixtures: DownloadsRemoved }),
});
export const Empty = meta.story({
  ...scene({ fixtureName: "no-notice", fixtures: NoNotice }),
  tags: ["scene", "renders-nothing"],
});
export const Long = meta.story({
  ...scene({ fixtureName: "long-notice", fixtures: LongNotice }),
});
export const Dismissed = meta.story({
  ...scene({ fixtureName: "dismissed", fixtures: PositionSynced }),
  tags: ["scene", "renders-nothing"],
  play: scriptPlay<StoryContext>(
    step("close the notice", async ({ canvas, userEvent }) => {
      await userEvent.click(await canvas.findByRole("button", { name: "close" }));
    }),
  ),
});
