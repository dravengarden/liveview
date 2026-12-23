import { Button, Stack, Typography } from "@mui/material";

/** Nothing on the shelf at all. */
export function EmptyShelfView(
  { message }: { readonly message: string },
): React.JSX.Element {
  return <Typography color="text.secondary">{message}</Typography>;
}

/** Search and filters left nothing; the way back is right there. */
export function NoResultsView(
  { message, backLabel, onBack }: {
    readonly message: string;
    readonly backLabel: string;
    readonly onBack: () => void;
  },
): React.JSX.Element {
  return (
    <Stack alignItems="flex-start" spacing={1}>
      <Typography color="text.secondary">
        {message}
      </Typography>
      <Button onClick={onBack}>
        {backLabel}
      </Button>
    </Stack>
  );
}
