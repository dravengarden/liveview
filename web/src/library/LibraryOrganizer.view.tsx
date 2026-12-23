import type { Ref } from "react";
import { Box, Button, Stack, Typography } from "@mui/material";

export interface LibraryOrganizerViewProps {
  readonly labels: {
    readonly undo: string;
    readonly unavailable: string;
    readonly name: string;
    readonly create: string;
    readonly rename: string;
    readonly destination: string;
    readonly root: string;
    readonly moveDirectory: string;
    readonly removeDirectory: string;
    readonly removeHint: string;
    readonly selection: string;
    readonly moveSelected: string;
    readonly selectAll: string;
  };
  /** Path of the folder being organized. */
  readonly location: string;
  /** The folders were never loaded, so nothing can be changed. */
  readonly available: boolean;
  readonly busy: boolean;
  /** Why the last change was refused. */
  readonly error: string;
  /** Absent when there is nothing to undo. */
  readonly onUndo?: (() => void) | undefined;
  /** The name field is uncontrolled, so an IME keeps its marked text. */
  readonly nameInputRef: Ref<HTMLInputElement>;
  readonly name: string;
  readonly onName: (name: string) => void;
  readonly onCreate: () => void;
  /** What can be done to the open folder itself; absent at the root. */
  readonly directoryActions?: {
    readonly onRename: () => void;
    readonly onMove: () => void;
    readonly onRemove: () => void;
  } | undefined;
  readonly destinations: readonly { readonly id: string; readonly path: string }[];
  /** Id of the chosen destination; empty for the root. */
  readonly destination: string;
  readonly onDestination: (id: string) => void;
  readonly titles: readonly {
    readonly slug: string;
    readonly label: string;
    readonly selected: boolean;
  }[];
  readonly selectedCount: number;
  readonly onSelect: (slug: string, selected: boolean) => void;
  readonly onSelectAll: () => void;
  readonly onMoveSelected: () => void;
  readonly more?: { readonly label: string; readonly onPress: () => void } | undefined;
}

const fieldSx = {
  minHeight: 44,
  p: 1.25,
  border: 1,
  borderColor: "divider",
  borderRadius: "14px",
  bgcolor: "background.paper",
  color: "text.primary",
  font: "inherit",
  width: "100%",
  minWidth: 0,
} as const;

/** Create, rename, move and remove folders, and file titles in them. */
export function LibraryOrganizerView({
  labels,
  location,
  available,
  busy,
  error,
  onUndo,
  nameInputRef,
  name,
  onName,
  onCreate,
  directoryActions,
  destinations,
  destination,
  onDestination,
  titles,
  selectedCount,
  onSelect,
  onSelectAll,
  onMoveSelected,
  more,
}: LibraryOrganizerViewProps): React.JSX.Element {
  const locked = !available || busy;
  return (
    <Stack spacing={2} sx={{ p: 2 }}>
      <Typography variant="body2" color="text.secondary">
        {location}
      </Typography>
      {onUndo && (
        <Button disableRipple disabled={busy} onClick={onUndo}>
          {labels.undo}
        </Button>
      )}
      {!available && <Typography>{labels.unavailable}</Typography>}
      {error && <Typography role="alert" color="error">{error}</Typography>}
      <Box
        component="label"
        htmlFor="lv-directory-name"
        sx={{ display: "grid", gap: 0.75 }}
      >
        <Typography variant="body2">{labels.name}</Typography>
        <Box
          component="input"
          id="lv-directory-name"
          ref={nameInputRef}
          defaultValue={name}
          onChange={(event) => onName(event.target.value)}
          sx={{ ...fieldSx, boxSizing: "border-box" }}
        />
      </Box>
      <Stack direction="row" gap={1}>
        <Button disableRipple disabled={locked || !name.trim()} onClick={onCreate}>
          {labels.create}
        </Button>
        {directoryActions && (
          <Button
            disableRipple
            disabled={locked || !name.trim()}
            onClick={directoryActions.onRename}
          >
            {labels.rename}
          </Button>
        )}
      </Stack>
      <Box
        component="label"
        htmlFor="lv-directory-destination"
        sx={{ display: "grid", gap: 0.75 }}
      >
        <Typography variant="body2">{labels.destination}</Typography>
        <Box
          component="select"
          id="lv-directory-destination"
          value={destination}
          onChange={(event) => onDestination(event.target.value)}
          sx={{
            ...fieldSx,
            // iOS zooms the page when a native select under 16px is focused.
            "@media (pointer: coarse)": { fontSize: "max(16px, 1rem)" },
          }}
        >
          <option value="">{labels.root}</option>
          {destinations.map(({ id, path }) => <option key={id} value={id}>{path}</option>)}
        </Box>
      </Box>
      {directoryActions && (
        <Stack direction="row" gap={1}>
          <Button disableRipple disabled={locked} onClick={directoryActions.onMove}>
            {labels.moveDirectory}
          </Button>
          <Button
            disableRipple
            disabled={locked}
            color="error"
            onClick={directoryActions.onRemove}
          >
            {labels.removeDirectory}
          </Button>
        </Stack>
      )}
      <Typography variant="body2" color="text.secondary">
        {labels.removeHint}
      </Typography>
      <Typography fontWeight={650}>
        {labels.selection}
      </Typography>
      <Button
        disableRipple
        disabled={locked || selectedCount === 0}
        onClick={onMoveSelected}
      >
        {labels.moveSelected}
      </Button>
      <Button disableRipple onClick={onSelectAll}>
        {labels.selectAll}
      </Button>
      {titles.map((title) => (
        <Box
          component="label"
          key={title.slug}
          sx={{
            display: "flex",
            alignItems: "center",
            gap: 1.5,
            minHeight: 44,
            cursor: "pointer",
            color: "text.primary",
            "& input": {
              width: 20,
              height: 20,
              flexShrink: 0,
              accentColor: "currentColor",
            },
          }}
        >
          <input
            type="checkbox"
            checked={title.selected}
            onChange={(event) => onSelect(title.slug, event.target.checked)}
          />
          <Typography variant="body2">{title.label}</Typography>
        </Box>
      ))}
      {more && (
        <Button disableRipple onClick={more.onPress}>
          {more.label}
        </Button>
      )}
    </Stack>
  );
}
