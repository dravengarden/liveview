import { Box, Stack, Typography } from "@mui/material";
import type { ReactNode } from "react";
import { SegmentedPill } from "@/ui/SegmentedPill.view.tsx";

export type SettingsPage = "settings" | "downloads";

export interface SettingsScreenViewProps {
  readonly page: SettingsPage;
  readonly onPageChange: (page: SettingsPage) => void;
  /** Without downloads there is one page and no switch. */
  readonly pages: readonly { readonly value: SettingsPage; readonly label: string }[];
  /** The preference sections, in order. */
  readonly children: ReactNode;
  readonly downloads: ReactNode;
}

/** Both pages stay mounted, so switching between them is instant and keeps
 *  their state. Each is a continuous grouped list (iOS-settings rhythm): the
 *  section headers do the separating, without floating dividers. */
export function SettingsScreenView(
  { page, onPageChange, pages, children, downloads }: SettingsScreenViewProps,
): ReactNode {
  const switchable = pages.length > 1;
  return (
    <Stack spacing={2}>
      {switchable && (
        <SegmentedPill
          value={page}
          onChange={onPageChange}
          options={pages}
          sx={{ alignSelf: "center" }}
        />
      )}
      <Stack spacing={2.25} sx={{ display: page === "settings" ? "flex" : "none" }}>
        {children}
      </Stack>
      {switchable && (
        <Box sx={{ display: page === "downloads" ? "block" : "none" }}>{downloads}</Box>
      )}
    </Stack>
  );
}

export function SettingsSectionView(
  { title, spacing = 1.5, children }: {
    readonly title: string;
    readonly spacing?: number;
    readonly children: ReactNode;
  },
): ReactNode {
  return (
    <Stack spacing={spacing}>
      <Typography variant="overline" color="text.secondary">{title}</Typography>
      {children}
    </Stack>
  );
}

export function AboutView(
  { text, build }: { readonly text: string; readonly build: string },
): ReactNode {
  return (
    <>
      <Typography variant="body2" color="text.secondary">{text}</Typography>
      <Typography variant="caption" color="text.disabled">{build}</Typography>
    </>
  );
}
