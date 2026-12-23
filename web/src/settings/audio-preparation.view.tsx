import { Box, Button, Collapse, Typography } from "@mui/material";
import { type ReactNode, useState } from "react";

export interface AudioPreparationViewProps {
  readonly summary: string;
  readonly detail: string;
  readonly hint: string;
  /** Pauses or resumes, depending on the queue. */
  readonly actionLabel: string;
  readonly busy: boolean;
  readonly error: string | undefined;
  readonly onAction: () => void;
}

/** One line about the server's audio queue that expands to its counts and the
 *  pause control. */
export function AudioPreparationView(props: AudioPreparationViewProps): ReactNode {
  const [open, setOpen] = useState(false);
  return (
    <Box data-testid="audio-preparation">
      <Button size="small" onClick={() => setOpen((shown) => !shown)} aria-expanded={open}>
        {props.summary}
      </Button>
      <Collapse in={open}>
        <Box sx={{ px: 1, pb: 1 }}>
          <Typography variant="body2" color="text.secondary">{props.detail}</Typography>
          <Typography variant="caption" color="text.secondary">{props.hint}</Typography>
          <Box>
            <Button disabled={props.busy} onClick={props.onAction}>{props.actionLabel}</Button>
          </Box>
          {props.error && <Typography role="alert" color="error">{props.error}</Typography>}
        </Box>
      </Collapse>
    </Box>
  );
}
