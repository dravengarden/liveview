import {
  Box,
  Button,
  Dialog,
  DialogActions,
  DialogContent,
  DialogContentText,
  DialogTitle,
  MenuItem,
  Select,
  Stack,
  Typography,
} from "@mui/material";
import type { ReactNode } from "react";

export interface DownloadCapViewProps {
  readonly label: string;
  readonly hint: string;
  readonly capGb: number;
  readonly presets: readonly number[];
  readonly onChange: (capGb: number) => void;
}

export function DownloadCapView(
  { label, hint, capGb, presets, onChange }: DownloadCapViewProps,
): ReactNode {
  return (
    <Stack direction="row" justifyContent="space-between" alignItems="center" sx={{ py: 0.25 }}>
      <Box>
        <Typography variant="body2">{label}</Typography>
        <Typography variant="caption" color="text.secondary">{hint}</Typography>
      </Box>
      <Select
        size="small"
        value={capGb}
        onChange={(event) => onChange(Number(event.target.value))}
        sx={{ minWidth: 90 }}
      >
        {presets.map((gb) => <MenuItem key={gb} value={gb}>{gb} GB</MenuItem>)}
      </Select>
    </Stack>
  );
}

export interface DeleteAudioDialogViewProps {
  readonly open: boolean;
  readonly title: string;
  readonly body: string;
  readonly cancelLabel: string;
  readonly confirmLabel: string;
  readonly onCancel: () => void;
  readonly onConfirm: () => void;
}

/** Confirms what deletes stored audio: a lower limit, or giving up kept files. */
export function DeleteAudioDialogView(props: DeleteAudioDialogViewProps): ReactNode {
  return (
    <Dialog open={props.open} onClose={props.onCancel}>
      <DialogTitle>{props.title}</DialogTitle>
      <DialogContent>
        <DialogContentText>{props.body}</DialogContentText>
      </DialogContent>
      <DialogActions>
        <Button onClick={props.onCancel}>{props.cancelLabel}</Button>
        <Button color="error" onClick={props.onConfirm}>{props.confirmLabel}</Button>
      </DialogActions>
    </Dialog>
  );
}
