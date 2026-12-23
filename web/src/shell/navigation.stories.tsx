import { scene, scriptPlay, step } from "@construct/core";
import { Box, Button, LinearProgress, List, ListItemButton, ListItemText } from "@mui/material";
import type { StoryContext } from "@storybook/react";
import type { ReactNode } from "react";
import { ShellLabelsConnector } from "@/i18n/i18n.connector.tsx";
import { English, Verbose } from "@/i18n/i18n.fixtures.ts";
import preview from "#storybook/preview.tsx";
import { BottomDock, DockPortal } from "./bottom-dock.tsx";
import { NavShell, type NavShellProps } from "./nav-shell.tsx";
import { FEW_ROWS, HUGE_ROWS, LONG_TITLE, NO_ROWS } from "./shell.fixtures.ts";

const meta = preview.meta({ title: "Shell/Navigation", component: ShellLabelsConnector });
export default meta;

const none = (): void => undefined;

const page = (paragraphs: number): ReactNode => (
  <Box sx={{ height: "100%", overflowY: "auto", p: 2, pb: "calc(var(--lv-dock-h, 0px) + 16px)" }}>
    {Array.from({ length: paragraphs }, (_, i) => <p key={i}>Paragraph {i + 1} of the open chapter.</p>)}
  </Box>
);

const shell = (
  rows: readonly string[],
  props: Partial<Omit<NavShellProps, "nav" | "children">> = {},
): ReactNode => (
  <NavShell
    appKey="shell-story"
    title="Reading the tides"
    navTitle="Contents"
    backLabel="Bookshelf"
    onBack={none}
    nav={({ closeMobile }) => (
      <List sx={{ height: "100%", overflowY: "auto" }}>
        {rows.map((row) => (
          <ListItemButton key={row} onClick={closeMobile}>
            <ListItemText primary={row} />
          </ListItemButton>
        ))}
      </List>
    )}
    {...props}
  >
    {page(80)}
  </NavShell>
);

const open = scriptPlay<StoryContext>(
  step("open the navigation", async ({ canvas, userEvent }) => {
    // A desktop shows its sidebar already.
    const toggle = canvas.queryByRole("button", { name: "Open navigation" });
    if (toggle) await userEvent.click(toggle);
  }),
);
const spatial = { mobilePresentation: "sidebar", barPosition: "bottom" } as const;

export const Reader = meta.story({
  ...scene({ fixtureName: "english", fixtures: English }),
  args: { children: shell(FEW_ROWS, spatial) },
});
export const Drawer = meta.story({
  ...scene({ fixtureName: "english", fixtures: English }),
  args: { children: shell(FEW_ROWS, { ...spatial, spatialAccessory: <Button>Play</Button> }) },
  play: open,
});
export const DrawerEmpty = meta.story({
  ...scene({ fixtureName: "english", fixtures: English }),
  args: { children: shell(NO_ROWS, spatial) },
  play: open,
});
export const DrawerHuge = meta.story({
  ...scene({ fixtureName: "english", fixtures: English }),
  args: { children: shell(HUGE_ROWS, spatial) },
  play: open,
});
export const Sheet = meta.story({
  ...scene({ fixtureName: "english", fixtures: English }),
  args: { children: shell(FEW_ROWS, { barPosition: "bottom" }) },
  play: open,
});
export const TopDrawer = meta.story({
  ...scene({ fixtureName: "english", fixtures: English }),
  args: { children: shell(FEW_ROWS) },
  play: open,
});
export const LongText = meta.story({
  ...scene({ fixtureName: "verbose", fixtures: Verbose }),
  args: {
    children: shell(FEW_ROWS, {
      ...spatial,
      title: LONG_TITLE,
      navTitle: LONG_TITLE,
      backLabel: LONG_TITLE,
    }),
  },
});

const dock = (rows: ReactNode, bar?: ReactNode): ReactNode => (
  <Box sx={{ position: "relative", height: "100dvh", overflow: "hidden" }}>
    <BottomDock bar={bar}>
      {page(80)}
      {rows}
    </BottomDock>
  </Box>
);
export const Dock = meta.story({
  ...scene({ fixtureName: "english", fixtures: English }),
  args: {
    children: dock(
      <>
        <DockPortal slot="accessory">
          <Box sx={{ p: 1 }}>Transport</Box>
        </DockPortal>
        <DockPortal slot="strip">
          <LinearProgress />
        </DockPortal>
      </>,
      <Box sx={{ p: 1 }}>Bar</Box>,
    ),
  },
});
export const DockEmpty = meta.story({
  ...scene({ fixtureName: "english", fixtures: English }),
  args: { children: dock(null) },
});
