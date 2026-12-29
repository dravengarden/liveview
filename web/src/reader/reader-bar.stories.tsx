import { composeFixtures, scene, scriptPlay, step } from "@construct/core";
import type { StoryContext } from "@construct/react/story";
import type { ReactNode } from "react";
import { Verbose } from "@/i18n/i18n.fixtures.ts";
import preview from "../../.construct/preview.tsx";
import {
  ReaderActionsConnector,
  ReaderTitleConnector,
  UntranslatedConnector,
} from "./reader-bar.connector.tsx";
import {
  AudiobookOpen,
  LongBarTitles,
  NothingOpen,
  ReadingAloud,
  TextOnly,
  TextWithAudiobook,
  UnknownChapter,
  Untranslated,
} from "./reader.fixtures.ts";

/** The parts in the order the navigation shell shows them. */
function Bar(): ReactNode {
  return (
    <>
      <div style={{ display: "flex", alignItems: "center", gap: 8, padding: 8 }}>
        <div style={{ flex: 1, minWidth: 0 }}>
          <ReaderTitleConnector />
        </div>
        <ReaderActionsConnector />
      </div>
      <UntranslatedConnector />
    </>
  );
}

const meta = preview.meta({
  title: "Reader/Bar",
  component: ReaderTitleConnector,
  render: () => <Bar />,
});
export default meta;

export const BothEditions = meta.story({
  ...scene({
    fixtureName: "both-editions",
    fixtures: TextWithAudiobook,
    alternatives: { "text-only": { layer: TextOnly } },
  }),
  play: scriptPlay<StoryContext>(
    step("offer read-aloud and the audiobook", async ({ canvas }) => {
      await canvas.findByRole("button", { name: "Read this page aloud", pressed: false });
      await canvas.findByRole("button", { name: "Listen (audiobook)", pressed: false });
    }),
  ),
});
export const Text = meta.story({
  ...scene({ fixtureName: "text-only", fixtures: TextOnly }),
});
export const Speaking = meta.story({
  ...scene({ fixtureName: "reading-aloud", fixtures: ReadingAloud }),
});
export const Audiobook = meta.story({
  ...scene({ fixtureName: "audiobook-open", fixtures: AudiobookOpen }),
});
export const Empty = meta.story({
  ...scene({ fixtureName: "nothing-open", fixtures: NothingOpen }),
  tags: ["scene", "renders-nothing"],
});
export const ChapterUnknown = meta.story({
  ...scene({ fixtureName: "unknown-chapter", fixtures: UnknownChapter }),
});
export const NotTranslated = meta.story({
  ...scene({ fixtureName: "untranslated", fixtures: Untranslated }),
});
export const LongTitles = meta.story({
  ...scene({ fixtureName: "long-titles", fixtures: LongBarTitles }),
});
export const LongLabels = meta.story({
  ...scene({ fixtureName: "verbose", fixtures: composeFixtures([Untranslated, Verbose]) }),
});
