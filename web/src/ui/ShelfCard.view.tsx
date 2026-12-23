import { Fragment } from "react";
import { Box, IconButton, Stack, Typography } from "@mui/material";
import {
  Headphones as AudiobookIcon,
  MenuBook as BookIcon,
} from "@mui/icons-material";
import { type HighlightSegment, SearchHighlight } from "./SearchHighlight.view.tsx";

/** Opens one rendition of the book. */
export interface ShelfCardAction {
  readonly label: string;
  readonly onPress: () => void;
}

export interface ShelfCardViewProps {
  readonly slug: string;
  readonly title: readonly HighlightSegment[];
  /** Folder, author or a kind badge, separated by dots. */
  readonly byline: readonly (readonly HighlightSegment[])[];
  /** The "continue" line; omitted when nothing is resumable. */
  readonly resumeLine?: string | undefined;
  /** The last line: why a search matched, or the description. */
  readonly note?: {
    readonly segments: readonly HighlightSegment[];
    readonly accent: boolean;
  } | undefined;
  /** Shown while narration is being generated. */
  readonly generatingLabel?: string | undefined;
  /** The denser one-line card of the Continue section. */
  readonly resumeOnly: boolean;
  /** Offline with nothing of this book downloaded: dimmed. */
  readonly unavailableOffline: boolean;
  readonly onOpen: () => void;
  readonly textAction?: ShelfCardAction | undefined;
  readonly audioAction?: ShelfCardAction | undefined;
}

/** One book on the shelf. */
export function ShelfCardView({
  slug,
  title,
  byline,
  resumeLine,
  note,
  generatingLabel,
  resumeOnly,
  unavailableOffline,
  onOpen,
  textAction,
  audioAction,
}: ShelfCardViewProps): React.JSX.Element {
  return (
    <Box
      data-lv-book={slug}
      data-lv-offline-unavailable={unavailableOffline ? "" : undefined}
      component="article"
      sx={{
        opacity: unavailableOffline ? 0.5 : 1,
        border: 1,
        borderColor: "divider",
        borderRadius: "14px",
        bgcolor: "background.paper",
        display: "flex",
        alignItems: "stretch",
        overflow: "hidden",
        height: "100%",
        width: "100%",
      }}
    >
      <Box
        component="button"
        onClick={onOpen}
        sx={{
          flex: 1,
          minWidth: 0,
          border: 0,
          bgcolor: "transparent",
          color: "text.primary",
          textAlign: "left",
          cursor: "pointer",
          p: resumeOnly ? 1.25 : 2,
          touchAction: "pan-y",
          "&:focus-visible": {
            outline: "2px solid",
            outlineColor: "primary.main",
            outlineOffset: -2,
          },
          "&:hover": { bgcolor: "action.hover" },
        }}
      >
        <Typography
          fontWeight={700}
          sx={{
            fontSize: resumeOnly ? "0.875rem" : "0.9375rem",
            lineHeight: 1.4,
            display: "-webkit-box",
            WebkitLineClamp: resumeOnly ? 1 : 2,
            WebkitBoxOrient: "vertical",
            overflow: "hidden",
          }}
        >
          <SearchHighlight segments={title} />
        </Typography>
        <Typography
          variant="caption"
          color="text.secondary"
          noWrap
          component="div"
          sx={{ mt: 0.5, display: resumeOnly ? "none" : "block" }}
        >
          {byline.map((segments, i) => (
            <Fragment key={i}>
              {i > 0 && " · "}
              <SearchHighlight segments={segments} />
            </Fragment>
          ))}
        </Typography>
        {resumeLine !== undefined && (
          <Typography
            variant="caption"
            color="primary.main"
            noWrap
            component="div"
            sx={{ mt: 0.5 }}
          >
            {resumeLine}
          </Typography>
        )}
        {note && (
          <Typography
            variant="caption"
            color={note.accent ? "primary.main" : "text.secondary"}
            noWrap
            component="div"
            sx={{ mt: 0.5 }}
          >
            <SearchHighlight segments={note.segments} />
          </Typography>
        )}
        {generatingLabel !== undefined && (
          <Typography
            variant="caption"
            color="text.secondary"
            component="div"
          >
            {generatingLabel}
          </Typography>
        )}
      </Box>
      <Stack
        direction={resumeOnly ? "row" : "column"}
        alignItems="center"
        justifyContent="center"
        sx={{ pr: 1 }}
      >
        {textAction && (
          <IconButton
            aria-label={textAction.label}
            onClick={textAction.onPress}
            sx={{ width: 44, height: 44 }}
          >
            <BookIcon fontSize="small" />
          </IconButton>
        )}
        {audioAction && (
          <IconButton
            aria-label={audioAction.label}
            onClick={audioAction.onPress}
            sx={{ width: 44, height: 44 }}
          >
            <AudiobookIcon fontSize="small" />
          </IconButton>
        )}
      </Stack>
    </Box>
  );
}
