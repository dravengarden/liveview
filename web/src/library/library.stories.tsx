import { mergeFixtures, scene, scriptPlay, seed, step } from "@construct/core";
import { Box } from "@mui/material";
import type { Decorator, StoryContext } from "@construct/react/story";
import { Verbose } from "@/i18n/i18n.fixtures.ts";
import preview from "../../.construct/preview.tsx";
import { AT_ROOT } from "./browse.domain.ts";
import { ShelfConnector } from "./library.connector.tsx";
import {
  alternatives,
  Collections,
  EmptyLibrary,
  failures,
  HugeLibrary,
  OfflineLibrary,
  Shelved,
} from "./library.fixtures.ts";
import { browse, searchText } from "./library.model.ts";

const fullScreen: Decorator = (Story) => (
  <Box sx={{ height: "100dvh", display: "flex", flexDirection: "column" }}>
    <Story />
  </Box>
);
const meta = preview.meta({
  title: "Library/Shelf",
  component: ShelfConnector,
  decorators: [fullScreen],
  args: { onOpen: () => undefined, navbarAtBottom: true, settings: null },
});
export default meta;

export const Home = meta.story({
  ...scene({ fixtureName: "shelved", fixtures: Shelved, alternatives, failures }),
});
/** The wide tier: the toolbar is at the head, beside the folder rail. */
export const TopToolbar = meta.story({
  args: { navbarAtBottom: false },
  ...scene({ fixtureName: "shelved", fixtures: Shelved }),
});
export const Empty = meta.story({
  ...scene({ fixtureName: "empty", fixtures: EmptyLibrary }),
});
export const Huge = meta.story({
  ...scene({ fixtureName: "huge", fixtures: HugeLibrary }),
});
export const AuthoredCollections = meta.story({
  ...scene({ fixtureName: "collections", fixtures: Collections }),
});
export const Offline = meta.story({
  ...scene({ fixtureName: "offline", fixtures: OfflineLibrary }),
});
export const Folder = meta.story({
  ...scene({
    fixtureName: "shelved",
    fixtures: Shelved,
    atoms: [seed(browse, { ...AT_ROOT, directory: "outdoors" })],
  }),
});
export const Filtered = meta.story({
  ...scene({
    fixtureName: "shelved",
    fixtures: Shelved,
    atoms: [
      seed(browse, { ...AT_ROOT, reading: "progress", tags: new Set(["subject.nature"]) }),
    ],
  }),
});
export const SearchResults = meta.story({
  ...scene({ fixtureName: "shelved", fixtures: Shelved, atoms: [seed(searchText, "coast")] }),
});
export const NoResults = meta.story({
  ...scene({ fixtureName: "shelved", fixtures: Shelved }),
  play: scriptPlay<StoryContext>(
    step("search for something that is not there", async ({ canvas, userEvent }) => {
      await userEvent.type(canvas.getByRole("textbox"), "zzzz");
    }),
  ),
});
export const LongLabels = meta.story({
  ...scene({ fixtureName: "verbose-shelved", fixtures: mergeFixtures(Shelved, Verbose) }),
});
