import { composeFixtures, scene } from "@construct/core";
import type { ReactNode } from "react";
import { Verbose } from "@/i18n/i18n.fixtures.ts";
import {
  BookListening,
  BookOffline,
  BookOpen,
  BookReadAloud,
  HugeBook,
  OnShelf,
} from "@/reader/reader.fixtures.ts";
import { Preferences } from "@/settings/settings.fixtures.ts";
import preview from "../../.storybook/preview.tsx";
import { ReaderStageConnector } from "./reader-stage.connector.tsx";

const slot = (text: string): ReactNode => (
  <div style={{ padding: 8, border: "1px dashed" }}>{text}</div>
);

const meta = preview.meta({
  title: "App/Reader stage",
  component: ReaderStageConnector,
  args: {
    title: slot("title"),
    actions: slot("actions"),
    settings: slot("settings"),
    contents: ({ visible, persistent }) =>
      slot(`contents, ${persistent ? "persistent" : "temporary"}, ${visible ? "shown" : "hidden"}`),
    notice: slot("notice"),
    textPage: () => slot("text page"),
    audioPage: ({ contentMaxWidth, lineHeight }) =>
      slot(`audio page, margin ${contentMaxWidth}, line height ${lineHeight}`),
    syncStatus: (book) => slot(`sync status of ${book}`),
    nowPlaying: ({ hidden }) => slot(`now playing, ${hidden ? "hidden" : "shown"}`),
    spatialPlayback: () => slot("spatial playback"),
  },
  decorators: [(Story) => (
    <div style={{ position: "relative", height: "100dvh" }}>
      <Story />
    </div>
  )],
});
export default meta;

const staged = (reader: typeof BookOpen) => composeFixtures([reader, Preferences]);

export const Text = meta.story({
  ...scene({ fixtureName: "book-open", fixtures: staged(BookOpen) }),
});
export const Speaking = meta.story({
  ...scene({ fixtureName: "read-aloud", fixtures: staged(BookReadAloud) }),
});
export const Audiobook = meta.story({
  ...scene({ fixtureName: "listening", fixtures: staged(BookListening) }),
});
export const Offline = meta.story({
  ...scene({ fixtureName: "book-offline", fixtures: staged(BookOffline) }),
});
export const Huge = meta.story({
  ...scene({ fixtureName: "huge-book", fixtures: staged(HugeBook) }),
});
/** No book is open: there is nothing to stage. */
export const Empty = meta.story({
  ...scene({ fixtureName: "on-shelf", fixtures: staged(OnShelf) }),
  tags: ["scene", "renders-nothing"],
});
export const LongLabels = meta.story({
  ...scene({
    fixtureName: "verbose",
    fixtures: composeFixtures([BookOpen, Preferences, Verbose]),
  }),
});
