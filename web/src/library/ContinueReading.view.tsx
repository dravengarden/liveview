import type { ReactNode } from "react";
import { Box, Button, Typography } from "@mui/material";

export interface ContinueReadingViewProps {
  readonly heading: string;
  /** One dense card per resumable title. */
  readonly cards: readonly { readonly slug: string; readonly card: ReactNode }[];
  /** Expands to a page or collapses again; absent when all titles fit. */
  readonly toggle?: { readonly label: string; readonly onPress: () => void } | undefined;
  /** Another page; absent when everything is listed. */
  readonly more?: { readonly label: string; readonly onPress: () => void } | undefined;
}

/** What the reader left unfinished. */
export function ContinueReadingView(
  { heading, cards, toggle, more }: ContinueReadingViewProps,
): React.JSX.Element {
  return (
    <>
      <Box
        component="section"
        aria-label={heading}
        sx={{ mb: 3 }}
      >
        <Typography
          variant="body2"
          fontWeight={650}
          color="text.secondary"
          sx={{ mb: 1 }}
        >
          {heading}
        </Typography>
        {cards.map(({ slug, card }) => (
          <Box
            key={slug}
            data-lv-resume={slug}
            sx={{ mb: 1 }}
          >
            {card}
          </Box>
        ))}
        {toggle && (
          <Button onClick={toggle.onPress}>
            {toggle.label}
          </Button>
        )}
      </Box>
      {more && (
        <Button sx={{ mb: 2 }} onClick={more.onPress}>
          {more.label}
        </Button>
      )}
    </>
  );
}
