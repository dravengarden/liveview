import {
  Check as CheckIcon,
  ExpandLess as CollapseIcon,
  ExpandMore as ExpandIcon,
} from "@mui/icons-material";
import { Box, Stack, Typography } from "@mui/material";
import type { SxProps, Theme } from "@mui/material/styles";
import { type ReactNode, useState } from "react";
import { activateOnKey } from "./activate-on-key.ts";

export interface FontOption {
  readonly id: string;
  /** A proper noun, so it is not translated. */
  readonly label: string;
  readonly note: string;
  /** CSS `font-family`; each option previews itself. */
  readonly stack: string;
}

export interface FontPickerViewProps {
  readonly label: string;
  readonly fonts: readonly FontOption[];
  /** The stored choice, which may name a font that no longer exists. */
  readonly value: string;
  /** The font in effect. */
  readonly current: FontOption | undefined;
  readonly onChange: (id: string) => void;
}

/** Card chrome shared by the summary and the options: a 2px ring that turns
 *  accent when active. */
const cardSx = (active: boolean): SxProps<Theme> => ({
  cursor: "pointer",
  borderRadius: 1,
  border: 2,
  borderColor: active ? "primary.main" : "divider",
  px: 1.5,
  py: 1,
  display: "flex",
  alignItems: "center",
  justifyContent: "space-between",
  gap: 1,
  transition: "border-color 0.15s ease",
  "&:hover": { borderColor: active ? "primary.main" : "text.secondary" },
  "&:focus-visible": {
    outline: "2px solid",
    outlineColor: "primary.main",
    outlineOffset: 2,
  },
});

/** Collapsed by default, because the preview cards would dominate the sheet: it
 *  shows the current face in itself, expands to the full list, and collapses
 *  again on a choice. */
export function FontPickerView(
  { label, fonts, value, current, onChange }: FontPickerViewProps,
): ReactNode {
  const [open, setOpen] = useState(false);
  if (!open) {
    return (
      <Box
        role="button"
        tabIndex={0}
        aria-expanded={false}
        onClick={() => setOpen(true)}
        onKeyDown={activateOnKey(() => setOpen(true))}
        aria-label={label}
        sx={cardSx(false)}
      >
        <Box sx={{ minWidth: 0 }}>
          <Typography variant="caption" color="text.secondary">{label}</Typography>
          <FontSample font={current} />
        </Box>
        <ExpandIcon sx={{ color: "text.secondary" }} />
      </Box>
    );
  }
  return (
    <Stack spacing={0.75}>
      <Box
        role="button"
        tabIndex={0}
        aria-expanded
        onClick={() => setOpen(false)}
        onKeyDown={activateOnKey(() => setOpen(false))}
        sx={{
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          cursor: "pointer",
          px: 0.5,
        }}
      >
        <Typography variant="body2">{label}</Typography>
        <CollapseIcon sx={{ color: "text.secondary" }} />
      </Box>
      {fonts.map((font) => {
        const selected = font.id === value;
        const choose = (): void => {
          onChange(font.id);
          setOpen(false);
        };
        return (
          <Box
            key={font.id}
            role="radio"
            aria-checked={selected}
            tabIndex={0}
            onClick={choose}
            onKeyDown={activateOnKey(choose)}
            sx={cardSx(selected)}
          >
            <Box sx={{ minWidth: 0 }}>
              <FontSample font={font} />
              <Typography variant="caption" color="text.secondary" noWrap>{font.note}</Typography>
            </Box>
            {selected && <CheckIcon fontSize="medium" color="primary" />}
          </Box>
        );
      })}
    </Stack>
  );
}

function FontSample({ font }: { readonly font: FontOption | undefined }): ReactNode {
  return (
    <Typography
      sx={{ fontFamily: font?.stack, fontSize: "1.05rem", lineHeight: 1.3 }}
      noWrap
    >
      {font?.label} · 阅读 Aa
    </Typography>
  );
}
