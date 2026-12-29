import { Close as CloseIcon } from "@mui/icons-material";
import { IconButton, Snackbar } from "@mui/material";
import type { ReactNode } from "react";

export interface NoticeViewProps {
  /** Null hides it. */
  readonly text: string | null;
  /** Stays until it is closed. */
  readonly lasting: boolean;
  readonly onDismiss: () => void;
}

/** A short message over everything, which leaves on its own. */
export function NoticeView({ text, lasting, onDismiss }: NoticeViewProps): ReactNode {
  return (
    <Snackbar
      open={text !== null}
      autoHideDuration={lasting ? null : 3000}
      // MUI close-button pattern: the explicit close action and the
      // auto-hide timeout dismiss; a click-away does NOT, so the toast
      // can't vanish on an unrelated tap mid-read.
      onClose={(_event, reason) => {
        if (reason !== "clickaway") onDismiss();
      }}
      message={text}
      anchorOrigin={{ vertical: "bottom", horizontal: "center" }}
      // Theme-adaptive surface: MUI's default snackbar is a fixed inverted
      // grey that clashes with sepia/night. Paint it as a themed paper
      // surface (border + elevation to stay distinct) so it matches the
      // bars/cards in every theme.
      ContentProps={{
        sx: {
          bgcolor: "background.paper",
          color: "text.primary",
          border: 1,
          borderColor: "divider",
          boxShadow: 6,
        },
      }}
      action={
        <IconButton size="small" aria-label="close" color="inherit" onClick={onDismiss}>
          <CloseIcon fontSize="medium" />
        </IconButton>
      }
    />
  );
}
