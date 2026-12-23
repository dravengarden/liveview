import { Headphones as AudiobookIcon, RecordVoiceOver as ReadAloudIcon } from "@mui/icons-material";
import { Alert, Box, IconButton, Typography } from "@mui/material";
import type { ReactNode } from "react";
import { rem } from "@/px";

export interface ReaderTitleViewProps {
  readonly title: string;
  /** The book, unless the title already names it. */
  readonly subtitle: string | undefined;
  readonly label: string;
  readonly onPress: () => void;
}

/** Where you ARE, the current chapter (bold), over the book it belongs to
 *  (muted). */
export function ReaderTitleView(
  { title, subtitle, label, onPress }: ReaderTitleViewProps,
): ReactNode {
  return (
    <Box
      role="button"
      tabIndex={0}
      aria-label={label}
      onClick={onPress}
      sx={{
        minWidth: 0,
        cursor: "pointer",
        display: "flex",
        flexDirection: "column",
        justifyContent: "center",
      }}
    >
      <Typography
        variant="subtitle2"
        noWrap
        color="text.primary"
        sx={{ fontWeight: 700, lineHeight: 1.25 }}
      >
        {title}
      </Typography>
      {subtitle && (
        <Typography variant="caption" noWrap color="text.secondary" sx={{ lineHeight: 1.2 }}>
          {subtitle}
        </Typography>
      )}
    </Box>
  );
}

export interface ReaderAction {
  readonly label: string;
  readonly active: boolean;
  readonly onPress: () => void;
}

export interface ReaderActionsViewProps {
  readonly readAloud: ReaderAction | undefined;
  readonly audiobook: ReaderAction | undefined;
}

function ActionButton(
  { label, active, onPress, children }: ReaderAction & { readonly children: ReactNode },
): ReactNode {
  return (
    <IconButton
      aria-label={label}
      aria-pressed={active}
      onClick={onPress}
      sx={{ width: 40, height: 40, color: active ? "primary.main" : "text.secondary" }}
    >
      {children}
    </IconButton>
  );
}

/** The two ways to listen. The headphones are the same glyph as the now-playing
 *  row's, in the accent while the audiobook page is open. */
export function ReaderActionsView({ readAloud, audiobook }: ReaderActionsViewProps): ReactNode {
  return (
    <>
      {readAloud && (
        <ActionButton {...readAloud}>
          <ReadAloudIcon sx={{ fontSize: rem(22) }} />
        </ActionButton>
      )}
      {audiobook && (
        <ActionButton {...audiobook}>
          <AudiobookIcon sx={{ fontSize: rem(22) }} />
        </ActionButton>
      )}
    </>
  );
}

/** The chapter is shown in another language than the one asked for. */
export function UntranslatedView({ text }: { readonly text: string }): ReactNode {
  return <Alert severity="info" square sx={{ py: 0.25 }}>{text}</Alert>;
}
