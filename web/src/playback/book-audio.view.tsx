import { Box, Button, Typography } from "@mui/material";

interface Action {
  readonly label: string;
  readonly onClick: () => void;
}

export interface BookAudioViewProps {
  readonly text: string;
  readonly failed: boolean;
  readonly actions: readonly Action[];
}

/** Whether the server makes the audio of a book, how far it is, and what the
 *  reader can do about it. */
export function BookAudioView({ text, failed, actions }: BookAudioViewProps): React.JSX.Element {
  return (
    <Box
      sx={{ display: "flex", flexWrap: "wrap", alignItems: "center", columnGap: 1 }}
      data-testid="book-audio"
    >
      <Typography
        variant="caption"
        role="status"
        color={failed ? "error" : "text.secondary"}
        sx={{ flex: "1 1 10em", fontVariantNumeric: "tabular-nums" }}
      >
        {text}
      </Typography>
      {actions.map(({ label, onClick }) => (
        <Button key={label} size="small" onClick={onClick}>{label}</Button>
      ))}
    </Box>
  );
}
