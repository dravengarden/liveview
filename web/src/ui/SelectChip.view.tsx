import type { ReactNode } from "react";
import { Box, MenuItem, Select, Typography } from "@mui/material";
import type { SxProps, Theme } from "@mui/material/styles";
import { Bedtime } from "@mui/icons-material";

// No underline, no caret, value-centred. Callers can layer on a pill/background
// via `sx` (the transport uses it bare in a 40px "ear"; the sheet gives it a
// rounded button surface).
const chipSelectSx = {
  "& .MuiSelect-select": {
    py: 0.5,
    // MUI reserves padding-right (24px) for the dropdown icon even with
    // IconComponent removed; force it off both sides so nothing is clipped.
    px: "0 !important",
    minHeight: "44px !important",
    display: "flex",
    alignItems: "center",
    justifyContent: "center",
    gap: 0.25,
  },
} as const;

export interface SelectChipOption {
  readonly value: number;
  readonly label: string;
}

export interface SelectChipProps {
  readonly ariaLabel: string;
  readonly value: number;
  readonly options: readonly SelectChipOption[];
  readonly onChange: (value: number) => void;
  /** What the closed chip shows. */
  readonly display: ReactNode;
  readonly sx?: SxProps<Theme> | undefined;
}

/** A menu whose closed state is just its value: no caret, the value IS the
 *  affordance. */
export function SelectChip(
  { ariaLabel, value, options, onChange, display, sx }: SelectChipProps,
): React.JSX.Element {
  return (
    <Select
      variant="standard"
      disableUnderline
      IconComponent={() => null}
      value={value}
      onChange={(e) => onChange(Number(e.target.value))}
      // The label belongs on the focusable combobox, not the wrapper root.
      inputProps={{ "aria-label": ariaLabel }}
      renderValue={() => display}
      sx={[chipSelectSx, ...(Array.isArray(sx) ? sx : [sx])]}
    >
      {options.map((option) => (
        <MenuItem key={option.value} value={option.value}>
          {option.label}
        </MenuItem>
      ))}
    </Select>
  );
}

/** Closed-chip display of a plain value ("1.25×"). */
export function SelectChipValue(
  { text }: { readonly text: string },
): React.JSX.Element {
  return (
    <Typography
      component="span"
      variant="body2"
      fontWeight={700}
      sx={{ fontVariantNumeric: "tabular-nums" }}
    >
      {text}
    </Typography>
  );
}

/** Closed-chip display of a sleep timer. Off → just the moon. Armed → a small
 *  moon stacked over the remaining time: a bare "1h15m" beside the transport
 *  read as chapter time, and stacking keeps the longest label ("1h30m") within
 *  the ear. */
export function SleepTimerValue(
  { remaining }: { readonly remaining: string | null },
): React.JSX.Element {
  if (remaining === null) {
    return <Bedtime sx={{ fontSize: "1.375rem", color: "text.secondary" }} />;
  }
  return (
    <Box
      component="span"
      sx={{
        display: "flex",
        flexDirection: "column",
        alignItems: "center",
        lineHeight: 1,
        color: "primary.main",
      }}
    >
      <Bedtime sx={{ fontSize: "0.875rem" }} />
      <Typography
        component="span"
        variant="caption"
        fontWeight={700}
        sx={{ fontVariantNumeric: "tabular-nums", lineHeight: 1.2 }}
      >
        {remaining}
      </Typography>
    </Box>
  );
}
