import { Check as CheckIcon } from "@mui/icons-material";
import { Box, Stack, ToggleButton, ToggleButtonGroup, Typography } from "@mui/material";
import type { ReactNode } from "react";
import { rem } from "@/px";
import type { ThemeMode, ThemeVariant } from "@/types/settings.domain";
import { activateOnKey } from "./activate-on-key.ts";
import type { ThemeSwatch } from "./settings.domain.ts";

export interface PaletteOption {
  readonly value: ThemeVariant;
  readonly label: string;
  /** Light half, dark half. */
  readonly swatches: readonly ThemeSwatch[];
}

export interface ThemePickerViewProps {
  readonly paletteLabel: string;
  readonly palettes: readonly PaletteOption[];
  readonly variant: ThemeVariant;
  readonly onVariantChange: (variant: ThemeVariant) => void;
  readonly modeLabel: string;
  readonly modes: readonly { readonly value: ThemeMode; readonly label: string }[];
  readonly mode: ThemeMode;
  readonly onModeChange: (mode: ThemeMode) => void;
}

/** The two theme axes: a palette (a light and dark colour pair) and which half
 *  of it to use, or to follow the OS. */
export function ThemePickerView(props: ThemePickerViewProps): ReactNode {
  return (
    <>
      <Stack spacing={1}>
        <Typography variant="body2">{props.paletteLabel}</Typography>
        <Box
          role="radiogroup"
          aria-label={props.paletteLabel}
          sx={{ display: "grid", gridTemplateColumns: "repeat(3, 1fr)", gap: 1 }}
        >
          {props.palettes.map((palette) => (
            <PaletteCard
              key={palette.value}
              palette={palette}
              selected={palette.value === props.variant}
              onSelect={() => props.onVariantChange(palette.value)}
            />
          ))}
        </Box>
      </Stack>
      <Stack spacing={1}>
        <Typography variant="body2">{props.modeLabel}</Typography>
        <ToggleButtonGroup
          size="small"
          exclusive
          value={props.mode}
          onChange={(_, mode: ThemeMode | null) => {
            // null: the active button was tapped again.
            if (mode) props.onModeChange(mode);
          }}
          sx={{ width: "100%", "& .MuiToggleButton-root": { flex: 1 } }}
        >
          {props.modes.map(({ value, label }) => (
            <ToggleButton key={value} value={value}>{label}</ToggleButton>
          ))}
        </ToggleButtonGroup>
      </Stack>
    </>
  );
}

function PaletteCard({ palette, selected, onSelect }: {
  readonly palette: PaletteOption;
  readonly selected: boolean;
  readonly onSelect: () => void;
}): ReactNode {
  return (
    <Box
      role="radio"
      aria-checked={selected}
      aria-label={palette.label}
      tabIndex={0}
      onClick={onSelect}
      onKeyDown={activateOnKey(onSelect)}
      sx={{
        cursor: "pointer",
        "&:focus-visible": {
          outline: "2px solid",
          outlineColor: "primary.main",
          outlineOffset: 2,
        },
        borderRadius: 1,
        border: 2,
        borderColor: selected ? "primary.main" : "divider",
        overflow: "hidden",
        transition: "border-color 0.15s ease",
        "&:hover": { borderColor: selected ? "primary.main" : "text.secondary" },
      }}
    >
      <Box sx={{ height: 44, display: "flex", position: "relative" }}>
        {palette.swatches.map(({ background, accent }) => (
          <Box
            key={background}
            sx={{
              flex: 1,
              bgcolor: background,
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
            }}
          >
            <Box sx={{ width: 18, height: 3, bgcolor: accent, borderRadius: 0.5 }} />
          </Box>
        ))}
        {selected && (
          <Box
            sx={{
              position: "absolute",
              top: 3,
              right: 3,
              width: 16,
              height: 16,
              borderRadius: "50%",
              bgcolor: "primary.main",
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
            }}
          >
            <CheckIcon sx={{ fontSize: rem(11), color: "white" }} />
          </Box>
        )}
      </Box>
      <Typography
        variant="caption"
        sx={{
          display: "block",
          textAlign: "center",
          py: 0.5,
          fontSize: "0.72rem",
          bgcolor: "background.paper",
        }}
      >
        {palette.label}
      </Typography>
    </Box>
  );
}
