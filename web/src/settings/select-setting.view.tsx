import { MenuItem, Select } from "@mui/material";
import type { ReactNode } from "react";
import { SettingRow } from "@/ui/SettingRow.view.tsx";

export interface SelectSettingViewProps {
  readonly label: string;
  readonly hint: string;
  readonly value: number;
  readonly options: readonly { readonly value: number; readonly label: string }[];
  readonly onChange: (value: number) => void;
  /** Names the control itself, which also keeps its width beside a long hint. */
  readonly testId?: string;
}

/** A setting with a small set of numeric presets. */
export function SelectSettingView(
  { label, hint, value, options, onChange, testId }: SelectSettingViewProps,
): ReactNode {
  return (
    <SettingRow
      label={label}
      hint={hint}
      control={
        <Select
          size="small"
          value={value}
          onChange={(event) => onChange(Number(event.target.value))}
          {...(testId && { inputProps: { "aria-label": label, "data-testid": testId } })}
          sx={{ minWidth: 104, ...(testId && { flexShrink: 0 }) }}
        >
          {options.map((option) => (
            <MenuItem key={option.value} value={option.value}>{option.label}</MenuItem>
          ))}
        </Select>
      }
    />
  );
}
