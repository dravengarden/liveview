import type { ReactNode } from "react";
import {
  Box,
  Button,
  IconButton,
  ToggleButton,
  ToggleButtonGroup,
  Tooltip,
  Typography,
} from "@mui/material";
import {
  MyLocation as LocateIcon,
  UnfoldLess as CollapseAllIcon,
  UnfoldMore as ExpandAllIcon,
} from "@mui/icons-material";
import { BookAudioView, type BookAudioViewProps } from "@/playback/book-audio.view.tsx";
import type { LangInfo } from "@/types/content.domain";

export interface ContentsHeaderProps {
  readonly labels: {
    readonly contents: string;
    readonly expandAll: string;
    readonly collapseAll: string;
    readonly reveal: string;
    readonly language: string;
    readonly retry: string;
    readonly useMobileData: string;
  };
  /** The persistent desktop pane owns the compact heading; temporary mobile
   *  navigation gets its labelled back/close header from NavShell instead. */
  readonly persistent: boolean;
  readonly allExpanded: boolean;
  readonly onToggleAll: () => void;
  /** There is a chapter to show in the list. */
  readonly canReveal: boolean;
  readonly onReveal: () => void;
  readonly langs: readonly LangInfo[];
  readonly currentLang: string;
  readonly onSwitchLang: (lang: string) => void;
  /** How much of the audio is on this device, or null where it is not tracked. */
  readonly audioCache: {
    readonly summary: string;
    readonly failed: boolean;
    /** The rest waits for the reader's word to use mobile data. */
    readonly waiting: boolean;
  } | null;
  readonly onRetryAudio: () => void;
  readonly onUseMobileData: () => void;
  /** Whether the server makes audio for the book; null when there is nothing to
   *  tell or to ask for. */
  readonly bookAudio: BookAudioViewProps | null;
}

/** The controls above the contents: expand, reveal, the language switcher and
 *  the state of the book's audio downloads. */
export function ContentsHeader({
  labels,
  persistent,
  allExpanded,
  onToggleAll,
  canReveal,
  onReveal,
  langs,
  currentLang,
  onSwitchLang,
  audioCache,
  onRetryAudio,
  onUseMobileData,
  bookAudio,
}: ContentsHeaderProps): ReactNode {
  return (
    <>
      {persistent && (
        <Box
          sx={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            px: 1,
            py: 0.5,
            borderBottom: 1,
            borderColor: (theme) =>
              `var(--lv-nav-divider, ${theme.palette.divider})`,
          }}
        >
          <Typography variant="subtitle2" sx={{ pl: 1, fontWeight: 700 }}>
            {labels.contents}
          </Typography>
          <Box sx={{ display: "flex", flexShrink: 0 }}>
            <Tooltip
              title={allExpanded ? labels.collapseAll : labels.expandAll}
            >
              <IconButton onClick={onToggleAll}>
                {allExpanded ? <CollapseAllIcon /> : <ExpandAllIcon />}
              </IconButton>
            </Tooltip>
            <Tooltip title={labels.reveal}>
              <span>
                <IconButton
                  onClick={onReveal}
                  disabled={!canReveal}
                >
                  <LocateIcon />
                </IconButton>
              </span>
            </Tooltip>
          </Box>
        </Box>
      )}

      {langs.length > 1 && (
        <Box
          sx={{
            display: "flex",
            alignItems: "center",
            justifyContent: persistent ? "flex-start" : "center",
            gap: persistent ? 1 : 0,
            px: persistent ? 1 : 1.5,
            pt: persistent ? 0.75 : 1.25,
            pb: persistent ? 0.75 : 1,
            borderBottom: persistent ? 1 : 0,
            borderColor: (theme) =>
              `var(--lv-nav-divider, ${theme.palette.divider})`,
          }}
        >
          <Typography
            variant="caption"
            sx={{
              display: persistent ? "block" : "none",
              flexShrink: 0,
              color: (theme) =>
                `var(--lv-nav-fg-dim, ${theme.palette.text.secondary})`,
            }}
          >
            {labels.language}
          </Typography>
          <ToggleButtonGroup
            size="small"
            exclusive
            value={currentLang}
            onChange={(_, value: string | null) => {
              if (value) {
                onSwitchLang(value);
              }
            }}
            sx={{
              flexWrap: "wrap",
              width: persistent ? "auto" : "100%",
              maxWidth: persistent ? "none" : 220,
              "& .MuiToggleButton-root": {
                flex: persistent ? "0 0 auto" : 1,
                minHeight: persistent ? 32 : 40,
              },
            }}
          >
            {langs.map((l) => (
              <ToggleButton
                key={l.lang}
                value={l.lang}
                sx={{ px: 1, py: 0.25, textTransform: "none" }}
              >
                {l.label}
              </ToggleButton>
            ))}
          </ToggleButtonGroup>
        </Box>
      )}

      {bookAudio && (
        <Box sx={{ px: 2.5, py: 0.75, borderBottom: 1, borderColor: "divider" }}>
          <BookAudioView {...bookAudio} />
        </Box>
      )}

      {audioCache && (
        <Box
          data-testid="book-audio-cache"
          sx={{
            px: 2.5,
            py: 0.75,
            display: "flex",
            alignItems: "center",
            gap: 1,
            borderBottom: 1,
            borderColor: "divider",
          }}
        >
          <Typography
            variant="caption"
            sx={{ flex: 1, color: "text.secondary", fontVariantNumeric: "tabular-nums" }}
          >
            {audioCache.summary}
          </Typography>
          {audioCache.failed && (
            <Button size="small" onClick={onRetryAudio}>{labels.retry}</Button>
          )}
          {audioCache.waiting && (
            <Button size="small" onClick={onUseMobileData}>{labels.useMobileData}</Button>
          )}
        </Box>
      )}
    </>
  );
}
