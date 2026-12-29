import { scene, scriptPlay, step } from "@construct/core";
import type { StoryContext } from "@construct/react/story";
import { within } from "@construct/react/testing";
import preview from "../../.construct/preview.tsx";
import {
  failures,
  HugeNotes as Huge,
  MandatoryRelease,
  NewerRelease,
  NoRelease,
} from "./native-release.fixtures.ts";
import { NativeReleaseUpdatePrompt } from "@/app/native-release.connector.tsx";

const meta = preview.meta({
  title: "Shell/Native release",
  component: NativeReleaseUpdatePrompt,
  args: { appId: "reader.example", manifestUrl: "/native-release.json" },
});
export default meta;

export const Newer = meta.story({
  ...scene({ fixtureName: "newer", fixtures: NewerRelease, failures }),
});
export const Mandatory = meta.story({
  ...scene({ fixtureName: "mandatory", fixtures: MandatoryRelease }),
});
export const HugeNotes = meta.story({
  ...scene({ fixtureName: "huge", fixtures: Huge }),
});
/** Nothing newer, or a check that failed: nothing is shown. */
export const NothingToOffer = meta.story({
  ...scene({ fixtureName: "none", fixtures: NoRelease }),
  tags: ["scene", "renders-nothing"],
});
export const StoreUnavailable = meta.story({
  ...scene({ fixtureName: "store-unavailable", fixtures: failures["store-unavailable"] }),
  play: scriptPlay<StoryContext>(
    step("open a store that cannot be reached", async ({ canvasElement, userEvent }) => {
      const page = within(canvasElement.ownerDocument.body);
      await userEvent.click(await page.findByRole("button", { name: "View in App Store" }));
      await page.findByText(/Could not open/);
    }),
  ),
});
