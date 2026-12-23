import {
  Alert,
  Button,
  Chip,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  Stack,
  Typography,
} from "@mui/material";
import OpenInNewIcon from "@mui/icons-material/OpenInNew";

export interface NativeReleaseUpdateViewProps {
  readonly currentVersion: string;
  readonly latestVersion: string;
  /** The installed version is no longer supported: no way to dismiss. */
  readonly mandatory: boolean;
  readonly releaseNotes?: string | undefined;
  /** The store could not be opened. */
  readonly openError: boolean;
  readonly labels: {
    readonly title: string;
    readonly mandatory: string;
    readonly storeHint: string;
    readonly openFailed: string;
    readonly later: string;
    /** Names the store the primary button opens. */
    readonly open: string;
  };
  readonly onDismiss: () => void;
  readonly onOpen: () => void;
}

/** The dialog offering a newer native app version. */
export function NativeReleaseUpdateView({
  currentVersion,
  latestVersion,
  mandatory,
  releaseNotes,
  openError,
  labels,
  onDismiss,
  onOpen,
}: NativeReleaseUpdateViewProps): React.JSX.Element {
  return (
    <Dialog
      open
      fullWidth
      maxWidth="xs"
      disableEscapeKeyDown={mandatory}
      onClose={(_event, reason) => {
        if (mandatory || reason === "backdropClick") return;
        onDismiss();
      }}
    >
      <DialogTitle>{labels.title}</DialogTitle>
      <DialogContent>
        <Stack spacing={2}>
          <Stack direction="row" spacing={1} alignItems="center">
            <Chip size="small" label={currentVersion} variant="outlined" />
            <Typography color="text.secondary">→</Typography>
            <Chip size="small" color="primary" label={latestVersion} />
          </Stack>
          {mandatory && <Alert severity="warning">{labels.mandatory}</Alert>}
          {releaseNotes && (
            <Typography variant="body2" color="text.secondary" sx={{ whiteSpace: "pre-wrap" }}>
              {releaseNotes}
            </Typography>
          )}
          <Typography variant="caption" color="text.secondary">
            {labels.storeHint}
          </Typography>
          {openError && <Alert severity="error">{labels.openFailed}</Alert>}
        </Stack>
      </DialogContent>
      <DialogActions>
        {!mandatory && <Button onClick={onDismiss}>{labels.later}</Button>}
        <Button
          variant="contained"
          endIcon={<OpenInNewIcon />}
          onClick={onOpen}
        >
          {labels.open}
        </Button>
      </DialogActions>
    </Dialog>
  );
}
