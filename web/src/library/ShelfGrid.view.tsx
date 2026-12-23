import type { ReactNode } from "react";
import { Box, Button, Typography } from "@mui/material";

/** A quiet heading over one part of the shelf. */
export function ShelfHeadingView(
  { children }: { readonly children: string },
): React.JSX.Element {
  return (
    <Typography
      component="h2"
      variant="body2"
      fontWeight={650}
      color="text.secondary"
      sx={{ mb: 1 }}
    >
      {children}
    </Typography>
  );
}

/** The titles of the current list. Text rows keep directory browsing and
 *  search inexpensive while scrolling. */
export function ShelfGridView(
  { children }: { readonly children: ReactNode },
): React.JSX.Element {
  return (
    <Box
      sx={{
        display: "grid",
        gridTemplateColumns: {
          xs: "minmax(0, 1fr)",
          lg: "repeat(2, minmax(0, 1fr))",
          xl: "repeat(3, minmax(0, 1fr))",
        },
        gap: 1,
        alignItems: "stretch",
      }}
    >
      {children}
    </Box>
  );
}

export function ShowMoreTitlesView(
  { label, onPress }: { readonly label: string; readonly onPress: () => void },
): React.JSX.Element {
  return (
    <Button
      variant="outlined"
      onClick={onPress}
      sx={{ mt: 3, minHeight: 44, width: "100%" }}
    >
      {label}
    </Button>
  );
}
