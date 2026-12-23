import { useState } from "react";
import {
  Box,
  Button,
  Chip,
  Collapse,
  FormControlLabel,
  Radio,
  RadioGroup,
  Stack,
  ToggleButton,
  ToggleButtonGroup,
  Typography,
} from "@mui/material";
import { ExpandMore as ExpandMoreIcon } from "@mui/icons-material";
import type { ReadingFilter } from "@/libraryDiscovery.domain.ts";
import type { FilterKind } from "./discovery.domain.ts";
import type { ShelfSort } from "./shelf.domain.ts";

export interface FilterOption<T extends string> {
  readonly value: T;
  readonly label: string;
}

export interface FacetTag {
  readonly id: string;
  readonly label: string;
  readonly selected: boolean;
  /** Titles left when this tag is added to the selection. */
  readonly count: number;
}

export interface Facet {
  readonly id: string;
  readonly label: string;
  /** How many tags it has, or how many of them are selected. */
  readonly summary: string;
  /** Whether it is folded until the reader decides. */
  readonly startsFolded: boolean;
  readonly tags: readonly FacetTag[];
}

export interface SortFilterViewProps {
  readonly labels: {
    readonly selected: string;
    readonly reading: string;
    readonly sort: string;
    readonly kind: string;
    /** Accessible name of the kind choice. */
    readonly filter: string;
  };
  readonly selectedTags: readonly { readonly id: string; readonly label: string }[];
  readonly facets: readonly Facet[];
  readonly onToggleTag: (id: string) => void;
  readonly reading: ReadingFilter;
  readonly readingOptions: readonly FilterOption<ReadingFilter>[];
  readonly onReading: (value: ReadingFilter) => void;
  readonly sort: ShelfSort;
  readonly sortOptions: readonly FilterOption<ShelfSort>[];
  readonly onSort: (value: ShelfSort) => void;
  readonly kind: FilterKind;
  /** Absent unless the shelf has both books and docs. */
  readonly kindOptions?: readonly FilterOption<FilterKind>[] | undefined;
  readonly onKind: (value: FilterKind) => void;
}

/** Sort & filter: both shelf-organizing controls in one surface. */
export function SortFilterView({
  labels,
  selectedTags,
  facets,
  onToggleTag,
  reading,
  readingOptions,
  onReading,
  sort,
  sortOptions,
  onSort,
  kind,
  kindOptions,
  onKind,
}: SortFilterViewProps): React.JSX.Element {
  // Explicit fold choices per facet; absent facets use `startsFolded`.
  const [facetOpen, setFacetOpen] = useState<Record<string, boolean>>({});
  return (
    <Stack spacing={3} sx={{ pb: 1 }}>
      {selectedTags.length > 0 && (
        <Stack spacing={1}>
          <Typography variant="overline" color="text.secondary">
            {labels.selected}
          </Typography>
          <Stack direction="row" useFlexGap flexWrap="wrap" gap={0.75}>
            {selectedTags.map((tag) => (
              <Chip
                key={tag.id}
                label={tag.label}
                color="primary"
                onDelete={() => onToggleTag(tag.id)}
              />
            ))}
          </Stack>
        </Stack>
      )}
      {facets.map((facet) => {
        const open = facetOpen[facet.id] ?? !facet.startsFolded;
        return (
          <Stack key={facet.id} spacing={1}>
            <Box
              component="button"
              type="button"
              aria-expanded={open}
              onClick={() => setFacetOpen((current) => ({ ...current, [facet.id]: !open }))}
              sx={{
                display: "flex",
                alignItems: "center",
                gap: 1,
                width: "100%",
                minHeight: 40,
                p: 0,
                border: 0,
                bgcolor: "transparent",
                color: "text.secondary",
                font: "inherit",
                textAlign: "left",
                cursor: "pointer",
              }}
            >
              <Typography variant="overline" sx={{ flex: 1, minWidth: 0 }}>
                {facet.label}
              </Typography>
              <Typography
                variant="caption"
                sx={{ fontVariantNumeric: "tabular-nums" }}
              >
                {facet.summary}
              </Typography>
              <ExpandMoreIcon
                fontSize="small"
                sx={{
                  transition: "transform .2s",
                  transform: open ? "rotate(180deg)" : "none",
                }}
              />
            </Box>
            {
              /* Folded facets don't mount their chips: a catalog-wide
                facet can hold hundreds of them. */
            }
            <Collapse in={open} timeout={180} unmountOnExit>
              <Stack direction="row" useFlexGap flexWrap="wrap" gap={0.75}>
                {facet.tags.map((tag) => (
                  <Chip
                    key={tag.id}
                    label={`${tag.label} · ${tag.count}`}
                    color={tag.selected ? "primary" : "default"}
                    variant={tag.selected ? "filled" : "outlined"}
                    disabled={!tag.selected && tag.count === 0}
                    onClick={() => onToggleTag(tag.id)}
                    sx={{ minHeight: 40 }}
                  />
                ))}
              </Stack>
            </Collapse>
          </Stack>
        );
      })}
      <Stack spacing={1}>
        <Typography variant="overline" color="text.secondary">
          {labels.reading}
        </Typography>
        <ToggleButtonGroup
          exclusive
          fullWidth
          size="small"
          value={reading}
          onChange={(_e, value: ReadingFilter | null) => value && onReading(value)}
        >
          {readingOptions.map(({ value, label }) => (
            <ToggleButton key={value} value={value}>
              {label}
            </ToggleButton>
          ))}
        </ToggleButtonGroup>
      </Stack>
      <Stack spacing={0.5}>
        <Typography variant="overline" color="text.secondary">
          {labels.sort}
        </Typography>
        <RadioGroup
          value={sort}
          onChange={(e) => onSort(e.target.value as ShelfSort)}
        >
          {sortOptions.map(({ value, label }) => (
            <FormControlLabel
              key={value}
              value={value}
              control={<Radio />}
              label={label}
            />
          ))}
        </RadioGroup>
      </Stack>
      {kindOptions && (
        <Stack spacing={1}>
          <Typography variant="overline" color="text.secondary">
            {labels.kind}
          </Typography>
          <ToggleButtonGroup
            exclusive
            fullWidth
            size="small"
            value={kind}
            onChange={(_e, value: FilterKind | null) => value && onKind(value)}
            aria-label={labels.filter}
          >
            {kindOptions.map(({ value, label }) => (
              <ToggleButton key={value} value={value}>
                {label}
              </ToggleButton>
            ))}
          </ToggleButtonGroup>
        </Stack>
      )}
    </Stack>
  );
}

/** Clear the filters, or go look at what they leave. */
export function SortFilterActionsView(
  { clearLabel, canClear, onClear, resultsLabel, onShowResults }: {
    readonly clearLabel: string;
    readonly canClear: boolean;
    readonly onClear: () => void;
    readonly resultsLabel: string;
    readonly onShowResults: () => void;
  },
): React.JSX.Element {
  return (
    <>
      <Button onClick={onClear} disabled={!canClear}>
        {clearLabel}
      </Button>
      <Button variant="contained" onClick={onShowResults}>
        {resultsLabel}
      </Button>
    </>
  );
}
