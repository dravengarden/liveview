import type { ReactNode } from "react";
import { Box, Stack, Typography } from "@mui/material";

export interface SettingRowProps {
  readonly label: string;
  readonly hint: string;
  /** The compact control on the right. */
  readonly control: ReactNode;
  /** `roomy` keeps a gap between text and control and lets the text shrink;
   *  `tight` is the denser row of the downloads section. */
  readonly density?: "roomy" | "tight";
}

/** A settings row: a label + one-line description on the left, a compact control
 *  on the right (the Matrix settings pattern — taps cleanly, self-documents). */
export function SettingRow(
  { label, hint, control, density = "roomy" }: SettingRowProps,
): React.JSX.Element {
  const text = (
    <>
      <Typography variant="body2">{label}</Typography>
      <Typography variant="caption" color="text.secondary">{hint}</Typography>
    </>
  );
  if (density === "tight") {
    return (
      <Stack direction="row" justifyContent="space-between" alignItems="center" sx={{ py: 0.25 }}>
        <Box>{text}</Box>
        {control}
      </Stack>
    );
  }
  return (
    <Stack direction="row" alignItems="center" justifyContent="space-between" spacing={2}>
      <Stack sx={{ minWidth: 0 }}>{text}</Stack>
      {control}
    </Stack>
  );
}
