import { composeFixtures, scene } from "@construct/core";
import { Verbose } from "@/i18n/i18n.fixtures.ts";
import preview from "../../.storybook/preview.tsx";
import { AppleKeyboard, OtherKeyboard } from "./reader.fixtures.ts";
import { ShortcutsConnector } from "./shortcuts.connector.tsx";

const meta = preview.meta({ title: "Reader/Shortcuts", component: ShortcutsConnector });
export default meta;

export const Apple = meta.story({
  ...scene({ fixtureName: "apple", fixtures: AppleKeyboard }),
});
export const Other = meta.story({
  ...scene({ fixtureName: "other", fixtures: OtherKeyboard }),
});
export const LongLabels = meta.story({
  ...scene({ fixtureName: "verbose", fixtures: composeFixtures([OtherKeyboard, Verbose]) }),
});
