import { scene, scriptPlay, step } from "@construct/core";
import { Button, List, ListItemButton, ListItemText } from "@mui/material";
import type { StoryContext } from "@storybook/react";
import { type ReactNode, useState } from "react";
import { ShellLabelsConnector } from "@/i18n/i18n.connector.tsx";
import { English, Verbose } from "@/i18n/i18n.fixtures.ts";
import preview from "#storybook/preview.tsx";
import { BottomSheet, type BottomSheetProps } from "./bottom-sheet.tsx";
import { DetentSheet, type DetentSheetProps } from "./detent-sheet.tsx";
import { SettingsSheet, ThemeModeControl } from "./settings-sheet.tsx";
import { FEW_ROWS, HUGE_ROWS, LONG_TITLE, NO_ROWS } from "./shell.fixtures.ts";

// The frames take children and own no state of the app. Their one Connector is
// the one that hands them the active language, with the frame in its slot.
const meta = preview.meta({ title: "Shell/Sheets", component: ShellLabelsConnector });
export default meta;

function Rows({ rows }: { readonly rows: readonly string[] }): ReactNode {
  return (
    <List>
      {rows.map((row) => (
        <ListItemButton key={row}>
          <ListItemText primary={row} />
        </ListItemButton>
      ))}
    </List>
  );
}

/** A page with an open sheet that can be dismissed and opened again. */
function Page({ sheet }: {
  readonly sheet: (state: { readonly open: boolean; readonly onClose: () => void }) => ReactNode;
}): ReactNode {
  const [open, setOpen] = useState(true);
  return (
    <main style={{ height: "100dvh", padding: 16 }}>
      <Button onClick={() => setOpen(true)}>Open the sheet</Button>
      {sheet({ open, onClose: () => setOpen(false) })}
    </main>
  );
}

const detent = (
  rows: readonly string[],
  props: Omit<DetentSheetProps, "open" | "onClose" | "children"> = {},
): ReactNode => (
  <Page
    sheet={(state) => <DetentSheet ariaLabel="Chapters" {...props} {...state}><Rows rows={rows} /></DetentSheet>}
  />
);
const bottom = (
  rows: readonly string[],
  props: Omit<BottomSheetProps, "open" | "onClose" | "children"> = {},
): ReactNode => (
  <Page
    sheet={(state) => <BottomSheet title="Chapters" {...props} {...state}><Rows rows={rows} /></BottomSheet>}
  />
);

export const Detent = meta.story({
  ...scene({ fixtureName: "english", fixtures: English }),
  args: { children: detent(FEW_ROWS) },
});
export const DetentEmpty = meta.story({
  ...scene({ fixtureName: "english", fixtures: English }),
  args: { children: detent(NO_ROWS) },
});
export const DetentHuge = meta.story({
  ...scene({ fixtureName: "english", fixtures: English }),
  args: { children: detent(HUGE_ROWS) },
});
export const DetentFromTop = meta.story({
  ...scene({ fixtureName: "english", fixtures: English }),
  args: { children: detent(FEW_ROWS, { anchor: "top" }) },
});

export const Sheet = meta.story({
  ...scene({ fixtureName: "english", fixtures: English }),
  args: { children: bottom(FEW_ROWS) },
});
export const SheetEmpty = meta.story({
  ...scene({ fixtureName: "english", fixtures: English }),
  args: { children: bottom(NO_ROWS) },
});
export const SheetHuge = meta.story({
  ...scene({ fixtureName: "english", fixtures: English }),
  args: { children: bottom(HUGE_ROWS, { actions: <Button>Save</Button> }) },
});
export const SheetCover = meta.story({
  ...scene({ fixtureName: "english", fixtures: English }),
  args: { children: bottom(HUGE_ROWS, { cover: true, mobileDismiss: "header" }) },
});
export const SheetLongText = meta.story({
  ...scene({ fixtureName: "verbose", fixtures: Verbose }),
  args: { children: bottom(FEW_ROWS, { title: LONG_TITLE }) },
});
export const SheetStack = meta.story({
  ...scene({ fixtureName: "english", fixtures: English }),
  args: {
    children: (
      <>
        {bottom(HUGE_ROWS, { forceSheet: true })}
        {bottom(FEW_ROWS, { forceSheet: true, title: "On top" })}
      </>
    ),
  },
});

function Settings({ rows }: { readonly rows: readonly string[] }): ReactNode {
  const [theme, setTheme] = useState<"system" | "light" | "dark">("system");
  return (
    <SettingsSheet cover>
      <ThemeModeControl value={theme} onChange={setTheme} />
      <Rows rows={rows} />
    </SettingsSheet>
  );
}
const open = step<StoryContext>("open the settings", async ({ canvas, userEvent }) => {
  await userEvent.click(canvas.getByRole("button", { name: "Settings" }));
});

export const SettingsRows = meta.story({
  ...scene({ fixtureName: "english", fixtures: English }),
  args: { children: <Settings rows={FEW_ROWS} /> },
  play: scriptPlay<StoryContext>(open),
});
export const SettingsHuge = meta.story({
  ...scene({ fixtureName: "english", fixtures: English }),
  args: { children: <Settings rows={HUGE_ROWS} /> },
  play: scriptPlay<StoryContext>(open),
});
