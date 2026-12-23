import { Button, Stack, Switch, Typography } from "@mui/material";
import type { ReactNode } from "react";

export interface BrowserDownloadsViewProps {
  /** What this browser cannot do, or does better once installed. */
  readonly notices: readonly string[];
  readonly label: string;
  readonly enabled: boolean;
  readonly onEnabledChange: (enabled: boolean) => void;
  readonly lifecycle: string;
  /** How safe the browser keeps the downloads, and its quota. */
  readonly storage: string;
  /** Undefined once the storage is safe, or where it cannot be asked for. */
  readonly keep: {
    readonly label: string;
    readonly busy: boolean;
    readonly onKeep: () => void;
  } | undefined;
  /** The browser's refusal. */
  readonly declined: string | undefined;
}

export function BrowserDownloadsView(props: BrowserDownloadsViewProps): ReactNode {
  return (
    <Stack spacing={1.25}>
      {props.notices.map((notice) => (
        <Typography key={notice} variant="body2" color="text.secondary">{notice}</Typography>
      ))}
      <Stack direction="row" alignItems="center" justifyContent="space-between">
        <Typography variant="body2">{props.label}</Typography>
        <Switch
          checked={props.enabled}
          size="small"
          onChange={(event) => props.onEnabledChange(event.target.checked)}
        />
      </Stack>
      <Typography variant="caption" color="text.secondary">{props.lifecycle}</Typography>
      <Typography variant="caption" color="text.secondary">{props.storage}</Typography>
      {props.keep && (
        <Button
          size="small"
          disabled={props.keep.busy}
          sx={{ alignSelf: "flex-start" }}
          onClick={props.keep.onKeep}
        >
          {props.keep.label}
        </Button>
      )}
      {props.declined && (
        <Typography role="status" variant="caption" color="text.secondary">
          {props.declined}
        </Typography>
      )}
    </Stack>
  );
}
