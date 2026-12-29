import { emptyFixture, scene, scriptPlay, step } from "@construct/core";
import { Box, Button, LinearProgress, List, ListItemButton, ListItemText } from "@mui/material";
import type { Decorator, StoryContext } from "@construct/react/story";
import { type ReactNode, useState } from "react";
import { ShellLabelsConnector } from "@/i18n/i18n.connector.tsx";
import { Verbose } from "@/i18n/i18n.fixtures.ts";
import preview from "../../.construct/preview.tsx";
import { BottomDock, DockPortal } from "./bottom-dock.frame.tsx";
import { NavShell, type NavShellProps } from "./nav-shell.frame.tsx";
import { FEW_ROWS, HUGE_ROWS, LONG_TITLE, NO_ROWS } from "./shell.fixtures.ts";

const none = (): void => undefined;

const page = (paragraphs: number): ReactNode => (
  <Box sx={{ height: "100%", overflowY: "auto", p: 2, pb: "calc(var(--lv-dock-h, 0px) + 16px)" }}>
    {Array.from({ length: paragraphs }, (_, i) => <p key={i}>Paragraph {i + 1} of the open chapter.</p>)}
  </Box>
);
const contents = (rows: readonly string[]): NavShellProps["nav"] => ({ closeMobile }) => (
  <List sx={{ height: "100%", overflowY: "auto" }}>
    {rows.map((row) => (
      <ListItemButton key={row} onClick={closeMobile}>
        <ListItemText primary={row} />
      </ListItemButton>
    ))}
  </List>
);

/** Keeps the choice an app would store: whether the sidebar is collapsed. */
const collapsible: Decorator<NavShellProps> = (Story, { args }) => {
  const [collapsed, setCollapsed] = useState(args.collapsed);
  return <Story args={{ ...args, collapsed, onCollapsedChange: setCollapsed }} />;
};

const meta = preview.meta({
  title: "Shell/Navigation",
  component: NavShell,
  args: {
    title: "Reading the tides",
    navTitle: "Contents",
    backLabel: "Bookshelf",
    onBack: none,
    nav: contents(FEW_ROWS),
    collapsed: false,
    onCollapsedChange: none,
    children: page(80),
  },
  decorators: [collapsible],
});
export default meta;

const open = scriptPlay<StoryContext>(
  step("open the navigation", async ({ canvas, userEvent }) => {
    // A desktop shows its sidebar already.
    const toggle = canvas.queryByRole("button", { name: "Open navigation" });
    if (toggle) await userEvent.click(toggle);
  }),
);
const spatial = { mobilePresentation: "sidebar", barPosition: "bottom" } as const;

/** With the strings of the chosen language, as in the app. */
export const Reader = meta.story({
  ...scene({ fixtureName: "no-services", fixtures: emptyFixture() }),
  args: spatial,
  render: (args) => (
    <ShellLabelsConnector>
      <NavShell {...args} />
    </ShellLabelsConnector>
  ),
});
export const Drawer = meta.story({
  ...scene({ fixtureName: "no-services", fixtures: emptyFixture() }),
  args: { ...spatial, spatialAccessory: <Button>Play</Button> },
  play: open,
});
export const DrawerEmpty = meta.story({
  ...scene({ fixtureName: "no-services", fixtures: emptyFixture() }),
  args: { ...spatial, nav: contents(NO_ROWS) },
  play: open,
});
export const DrawerHuge = meta.story({
  ...scene({ fixtureName: "no-services", fixtures: emptyFixture() }),
  args: { ...spatial, nav: contents(HUGE_ROWS) },
  play: open,
});
export const Sheet = meta.story({
  ...scene({ fixtureName: "no-services", fixtures: emptyFixture() }),
  args: { barPosition: "bottom" },
  play: open,
});
export const TopDrawer = meta.story({
  ...scene({ fixtureName: "no-services", fixtures: emptyFixture() }),
  play: open,
});
export const LongText = meta.story({
  ...scene({ fixtureName: "verbose", fixtures: Verbose }),
  args: { ...spatial, title: LONG_TITLE, navTitle: LONG_TITLE, backLabel: LONG_TITLE },
  render: (args) => (
    <ShellLabelsConnector>
      <NavShell {...args} />
    </ShellLabelsConnector>
  ),
});

/** The surface whose bottom edge the dock owns. */
const surface: Decorator = (Story) => (
  <Box sx={{ position: "relative", height: "100dvh", overflow: "hidden" }}>
    <Story />
  </Box>
);
const row = (text: string): ReactNode => <Box sx={{ p: 1 }}>{text}</Box>;
const progress: ReactNode = <LinearProgress />;

export const Dock = meta.story({
  ...scene({ fixtureName: "no-services", fixtures: emptyFixture() }),
  decorators: [surface],
  render: () => (
    <BottomDock bar={row("Bar")}>
      {page(80)}
      <DockPortal slot="accessory">{row("Transport")}</DockPortal>
      <DockPortal slot="strip">{progress}</DockPortal>
    </BottomDock>
  ),
});
export const DockEmpty = meta.story({
  ...scene({ fixtureName: "no-services", fixtures: emptyFixture() }),
  decorators: [surface],
  render: () => <BottomDock>{page(80)}</BottomDock>,
});
