import { Button, Stack, Typography } from "@mui/material";
import type { ReactNode } from "react";

export interface AccountViewProps {
  /** Whether this device is signed in, or why it is not. */
  readonly status: string;
  /** What that means for the books on this device. */
  readonly hint: string;
  readonly actions: readonly {
    readonly label: string;
    readonly onPress: () => void;
  }[];
  readonly busy: boolean;
  readonly error: string | undefined;
}

export function AccountView(
  { status, hint, actions, busy, error }: AccountViewProps,
): ReactNode {
  return (
    <Stack spacing={0.75}>
      <Typography role="status" variant="body2">{status}</Typography>
      <Typography variant="caption" color="text.secondary">{hint}</Typography>
      <Stack direction="row" sx={{ flexWrap: "wrap", gap: 1 }}>
        {actions.map(({ label, onPress }) => (
          <Button key={label} size="small" disabled={busy} onClick={onPress}>{label}</Button>
        ))}
      </Stack>
      {error !== undefined && (
        <Typography role="alert" variant="body2" color="error">{error}</Typography>
      )}
    </Stack>
  );
}
