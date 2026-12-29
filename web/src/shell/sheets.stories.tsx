import { emptyFixture, scene, scriptPlay, step } from "@construct/core";
import { Button, List, ListItemButton, ListItemText } from "@mui/material";
import type { Decorator, StoryContext } from "@construct/react/story";
import { type ReactNode, useState } from "react";
import { ShellLabelsConnector } from "@/i18n/i18n.connector.tsx";
import { Verbose } from "@/i18n/i18n.fixtures.ts";
import preview from "../../.construct/preview.tsx";
import { BottomSheet, type BottomSheetProps } from "./bottom-sheet.frame.tsx";
import { DetentSheet } from "./detent-sheet.frame.tsx";
import { SettingsSheet } from "./settings-sheet.frame.tsx";
import { ThemeModeControl } from "./settings-sheet.view.tsx";
import { FEW_ROWS, HUGE_ROWS, LONG_TITLE, NO_ROWS } from "./shell.fixtures.ts";

const rows = (names: readonly string[]): ReactNode => (
  <List>
    {names.map((name) => (
      <ListItemButton key={name}>
        <ListItemText primary={name} />
      </ListItemButton>
    ))}
  </List>
);

// The sheets take children and speak English on their own. Only a story about
// their translated strings places one in ShellLabelsConnector.
const meta = preview.meta({
  title: "Shell/Sheets",
  component: BottomSheet,
  args: { title: "Chapters", open: true, onClose: () => undefined, children: rows(FEW_ROWS) },
});
export default meta;

/** A page whose sheet can be dismissed and opened again. */
const dismissible: Decorator<BottomSheetProps> = (Story, { args }) => {
  const [open, setOpen] = useState(args.open);
  return (
    <main style={{ height: "100dvh", padding: 16 }}>
      <Button onClick={() => setOpen(true)}>Open the sheet</Button>
      <Story args={{ ...args, open, onClose: () => setOpen(false) }} />
    </main>
  );
};

export const Detent = meta.story({
  ...scene({ fixtureName: "no-services", fixtures: emptyFixture() }),
  decorators: [dismissible],
  render: ({ open, onClose, children }) => (
    <DetentSheet ariaLabel="Chapters" open={open} onClose={onClose}>{children}</DetentSheet>
  ),
});
export const DetentEmpty = Detent.extend({ args: { children: rows(NO_ROWS) } });
export const DetentHuge = Detent.extend({ args: { children: rows(HUGE_ROWS) } });
export const DetentFromTop = meta.story({
  ...scene({ fixtureName: "no-services", fixtures: emptyFixture() }),
  decorators: [dismissible],
  render: ({ open, onClose, children }) => (
    <DetentSheet ariaLabel="Chapters" anchor="top" open={open} onClose={onClose}>{children}</DetentSheet>
  ),
});

export const Sheet = meta.story({
  ...scene({ fixtureName: "no-services", fixtures: emptyFixture() }),
  decorators: [dismissible],
});
export const SheetEmpty = Sheet.extend({ args: { children: rows(NO_ROWS) } });
export const SheetHuge = Sheet.extend({
  args: { children: rows(HUGE_ROWS), actions: <Button>Save</Button> },
});
export const SheetCover = Sheet.extend({
  args: { children: rows(HUGE_ROWS), cover: true, mobileDismiss: "header" },
});
export const SheetLongText = meta.story({
  ...scene({ fixtureName: "verbose", fixtures: Verbose }),
  decorators: [dismissible],
  args: { title: LONG_TITLE },
  render: (args) => (
    <ShellLabelsConnector>
      <BottomSheet {...args} />
    </ShellLabelsConnector>
  ),
});
/** Two pages, the second one's sheet opened over the first one's. */
export const SheetStack = meta.story({
  ...scene({ fixtureName: "no-services", fixtures: emptyFixture() }),
  args: { forceSheet: true },
  decorators: [
    dismissible,
    (Story, { args }) => (
      <>
        <Story args={{ ...args, children: rows(HUGE_ROWS) }} />
        <Story args={{ ...args, title: "On top" }} />
      </>
    ),
  ],
});

function ThemeChoice(): ReactNode {
  const [theme, setTheme] = useState<"system" | "light" | "dark">("system");
  return <ThemeModeControl value={theme} onChange={setTheme} />;
}
const settings = (names: readonly string[]): ReactNode => (
  <>
    <ThemeChoice />
    {rows(names)}
  </>
);
const open = step<StoryContext>("open the settings", async ({ canvas, userEvent }) => {
  await userEvent.click(canvas.getByRole("button", { name: "Settings" }));
});

export const SettingsRows = meta.story({
  ...scene({ fixtureName: "no-services", fixtures: emptyFixture() }),
  render: () => <SettingsSheet cover>{settings(FEW_ROWS)}</SettingsSheet>,
  play: scriptPlay<StoryContext>(open),
});
export const SettingsHuge = meta.story({
  ...scene({ fixtureName: "no-services", fixtures: emptyFixture() }),
  render: () => <SettingsSheet cover>{settings(HUGE_ROWS)}</SettingsSheet>,
  play: scriptPlay<StoryContext>(open),
});
