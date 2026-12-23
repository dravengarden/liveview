import { scene, scriptPlay, step } from "@construct/core";
import type { StoryContext } from "@storybook/react";
import type { ReactNode } from "react";
import { within } from "storybook/test";
import { ShellLabelsConnector } from "@/i18n/i18n.connector.tsx";
import { English } from "@/i18n/i18n.fixtures.ts";
import preview from "#storybook/preview.tsx";
import { NativeReleaseUpdatePrompt } from "./native-release-update.tsx";
import { APP_ID, RELEASES } from "./shell.fixtures.ts";

const meta = preview.meta({ title: "Shell/Native release", component: ShellLabelsConnector });
export default meta;

const installed = async (): Promise<string> => "1.0.0";
const unavailable = async (): Promise<void> => {
  throw new Error("Opener unavailable");
};
const prompt = (manifestUrl: string): ReactNode => (
  <NativeReleaseUpdatePrompt
    appId={APP_ID}
    manifestUrl={manifestUrl}
    getCurrentVersion={installed}
    openUrl={unavailable}
  />
);

export const Newer = meta.story({
  ...scene({ fixtureName: "english", fixtures: English }),
  args: { children: prompt(RELEASES.newer) },
});
export const Mandatory = meta.story({
  ...scene({ fixtureName: "english", fixtures: English }),
  args: { children: prompt(RELEASES.mandatory) },
});
export const HugeNotes = meta.story({
  ...scene({ fixtureName: "english", fixtures: English }),
  args: { children: prompt(RELEASES.huge) },
});
/** Nothing newer: nothing is shown. */
export const UpToDate = meta.story({
  ...scene({ fixtureName: "english", fixtures: English }),
  args: { children: prompt(RELEASES.current) },
});
/** A failed check stays out of the reader's way. */
export const CheckFailed = meta.story({
  ...scene({ fixtureName: "english", fixtures: English }),
  args: { children: prompt(RELEASES.broken) },
});
export const StoreUnavailable = meta.story({
  ...scene({ fixtureName: "english", fixtures: English }),
  args: { children: prompt(RELEASES.newer) },
  play: scriptPlay<StoryContext>(
    step("open a store that cannot be reached", async ({ canvasElement, userEvent }) => {
      const page = within(canvasElement.ownerDocument.body);
      await userEvent.click(await page.findByRole("button", { name: "View in App Store" }));
      await page.findByText(/Could not open/);
    }),
  ),
});
