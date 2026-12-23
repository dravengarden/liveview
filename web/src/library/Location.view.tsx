import { Box, Button, IconButton, Stack } from "@mui/material";
import {
  DriveFileMove as OrganizeIcon,
  ExpandMore,
  FolderOutlined as FolderIcon,
} from "@mui/icons-material";

/**
 * The toolbar's location control. At the root it is a folder icon; inside a
 * folder it shows the folder's name. Either opens the location sheet, which
 * holds the path and the library organizer, so both stay bottom-reachable.
 */
export function LocationButtonView(
  { label, name, onOpen }: {
    readonly label: string;
    /** The open folder's name, or null at the root. */
    readonly name: string | null;
    readonly onOpen: () => void;
  },
): React.JSX.Element {
  if (name === null) {
    return (
      <IconButton
        data-lv-location
        aria-label={label}
        aria-haspopup="dialog"
        onClick={onOpen}
        sx={{ width: 44, height: 44, flexShrink: 0 }}
      >
        <FolderIcon />
      </IconButton>
    );
  }
  return (
    <Button
      data-lv-location
      data-lv-directory-path
      onClick={onOpen}
      aria-haspopup="dialog"
      aria-label={`${label}: ${name}`}
      startIcon={<FolderIcon />}
      endIcon={<ExpandMore />}
      sx={{
        // Fills the phone row; beside a search field it stays a label.
        flex: { xs: 1, sm: "0 1 auto" },
        maxWidth: { sm: 320 },
        minWidth: 0,
        minHeight: 44,
        justifyContent: "flex-start",
        textTransform: "none",
        color: "text.primary",
        "& .MuiButton-endIcon": { ml: "auto", pl: 0.5 },
      }}
    >
      <Box component="span" sx={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
        {name}
      </Box>
    </Button>
  );
}

export interface DirectoryBreadcrumbViewProps {
  readonly labels: {
    readonly location: string;
    readonly root: string;
    readonly organize: string;
  };
  /** From the root down to the open folder; empty at the root. */
  readonly ancestors: readonly { readonly id: string; readonly name: string }[];
  readonly onVisit: (id: string | null) => void;
  readonly onOrganize: () => void;
}

/** Where you are in the library, every ancestor one tap away, and the
 *  organizer for this level. */
export function DirectoryBreadcrumbView(
  { labels, ancestors, onVisit, onOrganize }: DirectoryBreadcrumbViewProps,
): React.JSX.Element {
  return (
    <Stack component="nav" aria-label={labels.location} spacing={0.5}>
      <Button
        data-lv-root
        onClick={() => onVisit(null)}
        aria-current={ancestors.length === 0 ? "page" : undefined}
        sx={{ justifyContent: "flex-start", minHeight: 44 }}
      >
        {labels.root}
      </Button>
      {ancestors.map((dir, depth) => (
        <Button
          key={dir.id}
          onClick={() => onVisit(dir.id)}
          aria-current={depth === ancestors.length - 1 ? "page" : undefined}
          sx={{
            justifyContent: "flex-start",
            minHeight: 44,
            pl: 2 + Math.min(depth, 6),
            textTransform: "none",
            overflowWrap: "anywhere",
          }}
        >
          {dir.name}
        </Button>
      ))}
      <Button
        data-lv-organize
        startIcon={<OrganizeIcon />}
        onClick={onOrganize}
        sx={{ justifyContent: "flex-start", minHeight: 44, mt: 1, color: "text.secondary" }}
      >
        {labels.organize}
      </Button>
    </Stack>
  );
}
