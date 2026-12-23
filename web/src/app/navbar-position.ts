import { useMediaQuery } from "@mui/material";

/** Whether the nav bar sits at the bottom. On the compact (mobile/tablet) tier it
 *  is ALWAYS there, the mobile-browser-style bar, and on desktop it is a top bar
 *  beside a left sidebar. There is no user choice for this, so it is just "are we
 *  on the compact tier". */
export function useNavbarAtBottom(): boolean {
  // Below 1000px the in-book NavShell uses a temporary navigation surface.
  // This keeps iPad portrait compact while giving iPad landscape a useful
  // persistent contents pane; it also follows Stage Manager window width.
  return useMediaQuery("(max-width:999.95px)");
}
