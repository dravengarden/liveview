import type { ReactNode } from "react";
import { Box, Dialog, DialogContent, DialogTitle, Typography } from "@mui/material";

export interface ShortcutGroupRow {
  readonly title: string;
  readonly rows: readonly { readonly label: string; readonly keys: readonly string[] }[];
}

/** The desktop keyboard-shortcut cheat-sheet — a centred Dialog (NOT the mobile
 *  DetentSheet). */
export function ShortcutsDialog({ open, title, groups, onClose }: {
  readonly open: boolean;
  readonly title: string;
  readonly groups: readonly ShortcutGroupRow[];
  readonly onClose: () => void;
}): ReactNode {
  return (
    <Dialog open={open} onClose={onClose} maxWidth="xs" fullWidth>
      <DialogTitle sx={{ fontWeight: 700 }}>{title}</DialogTitle>
      <DialogContent sx={{ pb: 3 }}>
        {groups.map((group) => (
          <Box key={group.title} sx={{ mb: 2, "&:last-child": { mb: 0 } }}>
            <Typography
              variant="overline"
              color="text.secondary"
              sx={{ display: "block", mb: 0.5 }}
            >
              {group.title}
            </Typography>
            {group.rows.map((row) => (
              <Box
                key={row.label}
                sx={{
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "space-between",
                  gap: 2,
                  py: 0.5,
                }}
              >
                <Typography variant="body2">{row.label}</Typography>
                <Box sx={{ display: "flex", gap: 0.5, flexShrink: 0 }}>
                  {row.keys.map((key, i) => <Kbd key={i}>{key}</Kbd>)}
                </Box>
              </Box>
            ))}
          </Box>
        ))}
      </DialogContent>
    </Dialog>
  );
}

function Kbd({ children }: { children: ReactNode }): ReactNode {
  return (
    <Box
      component="kbd"
      sx={{
        px: 0.75,
        py: 0.25,
        minWidth: 24,
        textAlign: "center",
        fontFamily: "inherit",
        fontSize: 12,
        fontWeight: 600,
        lineHeight: 1.5,
        color: "text.primary",
        bgcolor: "action.hover",
        border: 1,
        borderColor: "divider",
        borderRadius: 1,
        boxShadow: (th) => `0 1px 0 ${th.palette.divider}`,
      }}
    >
      {children}
    </Box>
  );
}
