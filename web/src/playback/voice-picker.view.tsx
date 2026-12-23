import { Box, Button, FormControl, InputLabel, MenuItem, Select, Typography } from "@mui/material";

export interface VoicePickerViewProps {
  readonly voices: readonly { readonly id: string; readonly label: string }[];
  /** Id of the playing voice; empty while none is chosen. */
  readonly voice: string;
  readonly disabled: boolean;
  /** Replaying needs a loaded chapter. */
  readonly replayDisabled: boolean;
  readonly status: string;
  readonly failed: boolean;
  readonly labels: { readonly voice: string; readonly replay: string };
  readonly onChoose: (voice: string) => void;
  readonly onReplay: () => void;
}

/** The narration voice of the playing chapter, and a replay to compare voices. */
export function VoicePickerView(
  { voices, voice, disabled, replayDisabled, status, failed, labels, onChoose, onReplay }:
    VoicePickerViewProps,
): React.JSX.Element {
  return (
    <Box sx={{ display: "flex", flexDirection: "column", gap: 1 }}>
      <FormControl fullWidth size="small">
        <InputLabel id="playback-voice-label">{labels.voice}</InputLabel>
        <Select
          labelId="playback-voice-label"
          label={labels.voice}
          value={voice}
          disabled={disabled}
          onChange={(event) => onChoose(event.target.value)}
          data-testid="playback-voice"
        >
          {voices.map(({ id, label }) => <MenuItem key={id} value={id}>{label}</MenuItem>)}
        </Select>
      </FormControl>
      <Typography variant="caption" color={failed ? "error" : "text.secondary"} role="status">
        {status}
      </Typography>
      <Button onClick={onReplay} disabled={replayDisabled} data-testid="replay-sentence">
        {labels.replay}
      </Button>
    </Box>
  );
}
