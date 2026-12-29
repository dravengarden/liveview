import { mergeFixtures, scene, scriptPlay, step } from "@construct/core";
import type { StoryContext } from "@construct/react/story";
import { Verbose } from "@/i18n/i18n.fixtures.ts";
import preview from "../../.construct/preview.tsx";
import { ConnectionConnector } from "./connection.connector.tsx";
import {
  alternatives,
  Connected,
  failures,
  Outage,
  Recovered,
  UpdateWaiting,
} from "./connection.fixtures.ts";

const meta = preview.meta({ title: "App/Connection", component: ConnectionConnector });
export default meta;

export const Offline = meta.story({
  ...scene({ fixtureName: "outage", fixtures: Outage, alternatives, failures }),
});
export const Empty = meta.story({
  ...scene({ fixtureName: "connected", fixtures: Connected }),
  tags: ["scene", "renders-nothing"],
});
export const Reconnected = meta.story({
  ...scene({ fixtureName: "recovered", fixtures: Recovered }),
});
export const Update = meta.story({
  ...scene({ fixtureName: "update-waiting", fixtures: UpdateWaiting }),
});
export const UpdateRetry = meta.story({
  ...scene({ fixtureName: "update-failed", fixtures: failures["update-failed"] }),
  play: scriptPlay<StoryContext>(
    step("tap the update that fails", async ({ canvas, userEvent }) => {
      await userEvent.click(canvas.getByRole("button"));
    }),
  ),
});
export const LongLabels = meta.story({
  ...scene({ fixtureName: "verbose-outage", fixtures: mergeFixtures(Outage, Verbose) }),
});
export const LongUpdateLabel = meta.story({
  ...scene({ fixtureName: "verbose-update", fixtures: mergeFixtures(UpdateWaiting, Verbose) }),
});
