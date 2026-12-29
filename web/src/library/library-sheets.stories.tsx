import { scene, scriptPlay, seed, step } from "@construct/core";
import type { StoryContext } from "@construct/react/story";
import { within } from "@construct/react/testing";
import preview from "../../.construct/preview.tsx";
import { AT_ROOT } from "./browse.domain.ts";
import { LibrarySheetsConnector } from "./library-sheets.connector.tsx";
import { EmptyLibrary, failures, HugeLibrary, Shelved } from "./library.fixtures.ts";
import { browse, openSheet } from "./library.model.ts";

const meta = preview.meta({
  title: "Library/Sheets",
  component: LibrarySheetsConnector,
  args: { navigate: () => undefined },
});
export default meta;

const inCoast = seed(browse, { ...AT_ROOT, directory: "coast" });

export const Location = meta.story({
  ...scene({ fixtureName: "shelved", fixtures: Shelved, atoms: [inCoast, seed(openSheet, "location")] }),
});
export const SortFilter = meta.story({
  ...scene({ fixtureName: "shelved", fixtures: Shelved, atoms: [seed(openSheet, "sort-filter")] }),
});
/** Facets with more values than fit start folded. */
export const HugeFacets = meta.story({
  ...scene({ fixtureName: "huge", fixtures: HugeLibrary, atoms: [seed(openSheet, "sort-filter")] }),
});
export const Organizer = meta.story({
  ...scene({ fixtureName: "shelved", fixtures: Shelved, atoms: [inCoast, seed(openSheet, "organize")] }),
});
/** The folders were never loaded, so there is nothing to change. */
export const OrganizerUnavailable = meta.story({
  ...scene({ fixtureName: "empty", fixtures: EmptyLibrary, atoms: [seed(openSheet, "organize")] }),
});
export const HugeOrganizer = meta.story({
  ...scene({ fixtureName: "huge", fixtures: HugeLibrary, atoms: [seed(openSheet, "organize")] }),
});
export const OrganizerRefused = meta.story({
  ...scene({
    fixtureName: "change-refused",
    fixtures: failures["change-refused"],
    atoms: [seed(openSheet, "organize")],
  }),
  play: scriptPlay<StoryContext>(
    step("make a change the server refuses", async ({ canvasElement, userEvent }) => {
      const page = within(canvasElement.ownerDocument.body);
      await userEvent.click(await page.findByRole("button", { name: "Undo last organization change" }));
      await page.findByRole("alert");
    }),
  ),
});
