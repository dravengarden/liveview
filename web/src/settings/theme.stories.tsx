import { scene } from "@construct/core";
import { Button, Paper, Typography } from "@mui/material";
import preview from "../../.storybook/preview.tsx";
import {
  ClassicDark,
  ClassicLight,
  FollowingSystem,
  WarmDark,
  WarmLight,
} from "./settings.fixtures.ts";
import { ThemeConnector } from "./theme.connector.tsx";

const meta = preview.meta({
  title: "Settings/Theme",
  component: ThemeConnector,
  args: {
    children: (
      <Paper variant="outlined" sx={{ m: 2, p: 2 }}>
        <Typography variant="h6">Reading the tides</Typography>
        <Typography color="text.secondary">Two highs and two lows make up most days.</Typography>
        <Button variant="contained">Open</Button>
      </Paper>
    ),
  },
});
export default meta;

export const Light = meta.story({
  ...scene({
    fixtureName: "classic-light",
    fixtures: ClassicLight,
    alternatives: {
      "classic-dark": { layer: ClassicDark },
      "warm-light": { layer: WarmLight },
      "warm-dark": { layer: WarmDark },
    },
  }),
});
export const Dark = meta.story({
  ...scene({ fixtureName: "classic-dark", fixtures: ClassicDark }),
});
export const Warm = meta.story({
  ...scene({ fixtureName: "warm-light", fixtures: WarmLight }),
});
export const WarmNight = meta.story({
  ...scene({ fixtureName: "warm-dark", fixtures: WarmDark }),
});
/** Nothing was chosen, and the operating system is dark. */
export const Empty = meta.story({
  args: { children: null },
  ...scene({ fixtureName: "following-system", fixtures: FollowingSystem }),
  tags: ["scene", "renders-nothing"],
});
