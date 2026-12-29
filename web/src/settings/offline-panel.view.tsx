import {
  Box,
  Button,
  CircularProgress,
  MenuItem,
  Select,
  Stack,
  Switch,
  Typography,
} from "@mui/material";
import { type ReactNode, useId } from "react";
import type { AudioPreloadStrategy } from "@/audio/preload.domain";
import { SettingRow } from "@/ui/SettingRow.view.tsx";

export interface OfflinePanelViewProps {
  /** Controls that only a browser needs. */
  readonly browser: ReactNode;
  readonly description: string;
  readonly strategy: PreloadStrategyViewProps;
  readonly wifiOnly: {
    readonly label: string;
    readonly hint: string;
    readonly checked: boolean;
    readonly disabled: boolean;
    readonly onChange: (on: boolean) => void;
  };
  readonly cap: ReactNode;
  readonly gauge: ReactNode;
  /** What the reader should know about the downloads. */
  readonly notes: ReactNode;
}

/** Deliberately minimal: text downloads by itself and audio fills the storage
 *  budget, so there is nothing to manage per book. */
export function OfflinePanelView(
  { browser, description, strategy, wifiOnly, cap, gauge, notes }: OfflinePanelViewProps,
): ReactNode {
  return (
    <Stack spacing={1.75}>
      {browser}
      <Typography variant="body2" color="text.secondary">{description}</Typography>
      <Stack>
        <PreloadStrategyView {...strategy} />
        <SettingRow
          density="tight"
          label={wifiOnly.label}
          hint={wifiOnly.hint}
          control={
            <Switch
              checked={wifiOnly.checked}
              disabled={wifiOnly.disabled}
              onChange={(event) => wifiOnly.onChange(event.target.checked)}
              size="small"
            />
          }
        />
        {cap}
      </Stack>
      {gauge}
      {notes}
    </Stack>
  );
}

export interface DownloadNoteViewProps {
  readonly text: string;
  readonly actionLabel: string;
  readonly onAction: () => void;
}

/** One thing to know, with the one thing to do about it. */
export function DownloadNoteView(
  { text, actionLabel, onAction }: DownloadNoteViewProps,
): ReactNode {
  return (
    <Stack direction="row" alignItems="center" justifyContent="space-between" spacing={2}>
      <Typography role="status" variant="body2" color="text.secondary" sx={{ minWidth: 0 }}>
        {text}
      </Typography>
      <Button size="small" sx={{ flexShrink: 0 }} onClick={onAction}>{actionLabel}</Button>
    </Stack>
  );
}

export interface PreloadStrategyViewProps {
  readonly label: string;
  readonly hint: string;
  readonly value: AudioPreloadStrategy;
  readonly options: readonly { readonly value: AudioPreloadStrategy; readonly label: string }[];
  readonly onChange: (strategy: AudioPreloadStrategy) => void;
}

function PreloadStrategyView(
  { label, hint, value, options, onChange }: PreloadStrategyViewProps,
): ReactNode {
  const labelId = useId();
  return (
    <Stack spacing={0.5} sx={{ mb: 1.5 }}>
      <Typography id={labelId} variant="body2">{label}</Typography>
      <Select
        size="small"
        value={value}
        labelId={labelId}
        data-testid="audio-preload-strategy"
        onChange={(event) => onChange(event.target.value)}
      >
        {options.map((option) => (
          <MenuItem key={option.value} value={option.value}>{option.label}</MenuItem>
        ))}
      </Select>
      <Typography variant="caption" color="text.secondary">{hint}</Typography>
    </Stack>
  );
}

export interface DownloadGaugeViewProps {
  readonly label: string;
  readonly usage: string;
  readonly breakdown: string;
  /** Transfer rate; shown with a spinner, only while bytes are moving. */
  readonly speed: string | undefined;
  readonly usedPct: number;
  readonly targetPct: number;
  readonly tone: "complete" | "waiting" | "normal";
}

const TONE_COLOR = {
  complete: "success.main",
  waiting: "warning.main",
  normal: "primary.main",
} as const;

/** A two-tone gauge: a soft tint for what the library needs, a solid fill for
 *  what is stored, on a quiet track. */
export function DownloadGaugeView(
  { label, usage, breakdown, speed, usedPct, targetPct, tone }: DownloadGaugeViewProps,
): ReactNode {
  return (
    <Box>
      <Stack direction="row" justifyContent="space-between" alignItems="center" spacing={1}>
        <Stack direction="row" alignItems="center" spacing={0.75} sx={{ minWidth: 0 }}>
          {speed !== undefined && (
            <CircularProgress size={13} thickness={5} sx={{ color: "text.disabled" }} />
          )}
          <Typography variant="body2">{label}</Typography>
        </Stack>
        <Typography
          variant="body2"
          color="text.secondary"
          sx={{ fontVariantNumeric: "tabular-nums" }}
        >
          {usage}
        </Typography>
      </Stack>
      <Box
        sx={{
          position: "relative",
          height: 6,
          mt: 1,
          borderRadius: 3,
          overflow: "hidden",
          bgcolor: "action.hover",
        }}
      >
        <Box
          // Not `sx`: a new CSS rule per value restyles the whole document.
          style={{ width: `${targetPct}%` }}
          sx={{
            position: "absolute",
            inset: 0,
            bgcolor: "primary.main",
            opacity: 0.22,
            transition: "width .5s ease",
          }}
        />
        <Box
          style={{ width: `${usedPct}%` }}
          sx={{
            position: "absolute",
            top: 0,
            left: 0,
            bottom: 0,
            borderRadius: 3,
            bgcolor: TONE_COLOR[tone],
            transition: "width .5s ease",
          }}
        />
      </Box>
      <Stack direction="row" justifyContent="space-between" sx={{ mt: 0.75 }} spacing={1}>
        <Typography variant="caption" color="text.secondary" sx={{ minWidth: 0 }}>
          {breakdown}
        </Typography>
        {speed !== undefined && (
          <Typography
            variant="caption"
            color="text.secondary"
            sx={{ flexShrink: 0, fontVariantNumeric: "tabular-nums" }}
          >
            {speed}
          </Typography>
        )}
      </Stack>
    </Box>
  );
}
