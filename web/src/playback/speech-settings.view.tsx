import type { ReactNode } from "react";
import {
  Alert,
  Box,
  Button,
  FormControl,
  FormControlLabel,
  InputLabel,
  MenuItem,
  Select,
  Switch,
  TextField,
  Typography,
} from "@mui/material";

interface Choice {
  readonly value: string | number;
  readonly label: string;
}

/** A choice of the scope's own value, or "" to inherit it. */
export interface OverrideField {
  readonly label: string;
  readonly value: string | number;
  readonly choices: readonly Choice[];
  /** The chosen value as text; "" inherits. */
  readonly onChange: (value: string) => void;
}

/** A switch that overrides a list, and the editor it reveals. */
interface OverrideList {
  readonly toggleLabel: string;
  readonly overridden: boolean;
  readonly onToggle: (overridden: boolean) => void;
  readonly label: string;
}

export interface OverrideText extends OverrideList {
  readonly hint: string;
  readonly text: string;
  readonly onChange: (text: string) => void;
}

export interface OverrideVoices extends OverrideList {
  readonly selected: readonly string[];
  /** The selected voices by name, as the closed field shows them. */
  readonly selectedText: string;
  readonly choices: readonly Choice[];
  readonly onChange: (voices: string[]) => void;
}

export interface SpeechSettingsViewProps {
  readonly title: string;
  readonly scope: {
    readonly label: string;
    readonly value: string;
    readonly choices: readonly Choice[];
    readonly onChange: (scope: string) => void;
  };
  readonly inheritHint: string;
  /** Only for a server without an audio switch for each book. */
  readonly generation: OverrideField | undefined;
  readonly voice: OverrideField;
  readonly bitrate: OverrideField;
  readonly currentBitrate: string;
  readonly speed: OverrideField;
  readonly speedHint: string;
  readonly voices: OverrideVoices;
  readonly pronunciation: OverrideText;
  readonly speakers: OverrideText;
  /** The policies are loaded and can be edited. */
  readonly ready: boolean;
  readonly saving: boolean;
  readonly error: string | undefined;
  /** Shown once the last save succeeded. */
  readonly savedText: string | undefined;
  readonly saveLabel: string;
  readonly onSave: () => void;
}

const options = (choices: readonly Choice[]): ReactNode =>
  choices.map(({ value, label }) => <MenuItem key={value} value={value}>{label}</MenuItem>);

function OverrideSelect(
  { name, testId, field, disabled }: {
    readonly name: string;
    readonly testId: string;
    readonly field: OverrideField;
    readonly disabled: boolean;
  },
): React.JSX.Element {
  const labelId = `speech-${name}-label`;
  return (
    <FormControl fullWidth size="small">
      <InputLabel shrink id={labelId}>{field.label}</InputLabel>
      <Select
        displayEmpty
        labelId={labelId}
        label={field.label}
        value={field.value}
        onChange={(event) => field.onChange(String(event.target.value))}
        disabled={disabled}
        data-testid={testId}
      >
        {options(field.choices)}
      </Select>
    </FormControl>
  );
}

function OverrideSwitch(
  { list, disabled }: { readonly list: OverrideList; readonly disabled: boolean },
): React.JSX.Element {
  return (
    <FormControlLabel
      control={
        <Switch
          checked={list.overridden}
          disabled={disabled}
          onChange={(_, overridden) => list.onToggle(overridden)}
        />
      }
      label={list.toggleLabel}
    />
  );
}

function OverrideTextField(
  { list, multiline, disabled }: {
    readonly list: OverrideText;
    readonly multiline: boolean;
    readonly disabled: boolean;
  },
): React.JSX.Element {
  return (
    <TextField
      {...(multiline ? { multiline: true, minRows: 2 } : {})}
      label={list.label}
      helperText={list.hint}
      value={list.text}
      onChange={(event) => list.onChange(event.target.value)}
      disabled={disabled}
    />
  );
}

/** Speech generation policies of one scope: every field either inherits or
 *  overrides its parent. */
export function SpeechSettingsView(props: SpeechSettingsViewProps): React.JSX.Element {
  const { scope, voices, pronunciation, speakers, ready, saving } = props;
  const disabled = saving || !ready;
  return (
    <Box
      sx={{ display: "flex", flexDirection: "column", gap: 2, borderTop: 1, borderColor: "divider", pt: 2 }}
      data-testid="speech-settings"
    >
      <Typography variant="subtitle2">{props.title}</Typography>
      <FormControl fullWidth size="small">
        <InputLabel id="speech-scope-label">{scope.label}</InputLabel>
        <Select
          labelId="speech-scope-label"
          label={scope.label}
          value={scope.value}
          onChange={(event) => scope.onChange(event.target.value)}
          disabled={saving}
          data-testid="speech-scope"
        >
          {options(scope.choices)}
        </Select>
      </FormControl>
      <Typography variant="caption" color="text.secondary">{props.inheritHint}</Typography>
      {props.generation && (
        <OverrideSelect
          name="generation"
          testId="speech-generation"
          field={props.generation}
          disabled={disabled}
        />
      )}
      <OverrideSelect name="default" testId="speech-default-voice" field={props.voice} disabled={disabled} />
      <OverrideSelect name="bitrate" testId="speech-bitrate" field={props.bitrate} disabled={disabled} />
      <Typography variant="caption" color="text.secondary">{props.currentBitrate}</Typography>
      <OverrideSelect name="speed" testId="speech-speed" field={props.speed} disabled={disabled} />
      <Typography variant="caption" color="text.secondary">{props.speedHint}</Typography>
      <OverrideSwitch list={voices} disabled={disabled} />
      {voices.overridden && (
        <FormControl fullWidth size="small">
          <InputLabel id="speech-allowed-label">{voices.label}</InputLabel>
          <Select
            multiple
            labelId="speech-allowed-label"
            label={voices.label}
            value={[...voices.selected]}
            renderValue={() => voices.selectedText}
            onChange={({ target: { value } }) =>
              voices.onChange(typeof value === "string" ? value.split(",") : value)}
            disabled={saving}
          >
            {options(voices.choices)}
          </Select>
        </FormControl>
      )}
      <OverrideSwitch list={pronunciation} disabled={disabled} />
      {pronunciation.overridden && (
        <OverrideTextField list={pronunciation} multiline disabled={saving} />
      )}
      <OverrideSwitch list={speakers} disabled={disabled} />
      {speakers.overridden && (
        <OverrideTextField list={speakers} multiline={false} disabled={saving} />
      )}
      {props.error !== undefined && <Alert severity="error">{props.error}</Alert>}
      {props.savedText !== undefined && (
        <Typography role="status" color="success.main">{props.savedText}</Typography>
      )}
      <Button variant="contained" onClick={props.onSave} disabled={disabled} data-testid="speech-save">
        {props.saveLabel}
      </Button>
    </Box>
  );
}
