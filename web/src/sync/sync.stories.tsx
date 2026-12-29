import { mergeFixtures, scene, scriptPlay, step } from "@construct/core";
import type { StoryContext } from "@construct/react/story";
import { Verbose } from "@/i18n/i18n.fixtures.ts";
import preview from "../../.construct/preview.tsx";
import { SyncStatusConnector } from "./sync.connector.tsx";
import { ChaptersFailed, Generating, HugeQueue, OPEN_BOOK, Quiet } from "./sync.fixtures.ts";

const meta = preview.meta({ title: "Sync/Status", component: SyncStatusConnector });
export default meta;

const alternatives = { quiet: { layer: Quiet }, huge: { layer: HugeQueue } };
const failures = { "chapters-failed": ChaptersFailed };

const openDetails = scriptPlay<StoryContext>(
  step("open the details", async ({ canvas, userEvent }) => {
    await userEvent.click(canvas.getByRole("button"));
  }),
);

export const Shelf = meta.story({
  ...scene({ fixtureName: "generating", fixtures: Generating, alternatives, failures }),
});
export const Reader = meta.story({
  ...scene({ fixtureName: "generating-book", fixtures: Generating }),
  args: { bookSlug: OPEN_BOOK },
});
export const Empty = meta.story({
  ...scene({ fixtureName: "quiet", fixtures: Quiet }),
  tags: ["scene", "renders-nothing"],
});
export const HugeReader = meta.story({
  ...scene({ fixtureName: "huge-book", fixtures: HugeQueue }),
  args: { bookSlug: OPEN_BOOK },
});
export const Details = meta.story({
  ...scene({ fixtureName: "details", fixtures: Generating }),
  play: openDetails,
});
export const HugeDetails = meta.story({
  ...scene({ fixtureName: "huge-details", fixtures: HugeQueue }),
  play: openDetails,
});
export const FailedDetails = meta.story({
  ...scene({ fixtureName: "failed-details", fixtures: ChaptersFailed }),
  play: openDetails,
});
export const LongText = meta.story({
  ...scene({ fixtureName: "verbose", fixtures: mergeFixtures(Generating, Verbose) }),
  play: openDetails,
});
