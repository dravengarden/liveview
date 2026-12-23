import { Box } from "@mui/material";
import { alpha } from "@mui/material/styles";

/** One run of text; `mark` runs are emphasized. */
export interface HighlightSegment {
  readonly text: string;
  readonly mark: boolean;
}

/** Text with the spans a search matched emphasized. A flat tint, never a filter
 * or blend mode, so it stays cheap inside the scrolling shelf. */
export function SearchHighlight(
  { segments }: { readonly segments: readonly HighlightSegment[] },
): React.JSX.Element {
  return (
    <>
      {segments.map((segment, i) =>
        segment.mark
          ? (
            <Box
              component="mark"
              key={i}
              sx={{
                bgcolor: (theme) => alpha(theme.palette.primary.main, 0.28),
                color: "inherit",
                borderRadius: "3px",
                px: "1px",
                mx: "-1px",
              }}
            >
              {segment.text}
            </Box>
          )
          : segment.text
      )}
    </>
  );
}
