import type { SyntheticEvent } from "react";
import { Box } from "@mui/material";
import { alpha } from "@mui/material/styles";
import { Headphones as AudiobookIcon } from "@mui/icons-material";

/** The calm gradient behind (or instead of) a book's artwork. `alphaValue`
 *  paints it as a wash whose tail fades to half strength. */
function hueGradient(hue: number, alphaValue?: number): string {
  const head = alphaValue === undefined ? "" : ` / ${alphaValue}`;
  const tail = alphaValue === undefined ? "" : ` / ${alphaValue / 2}`;
  return `linear-gradient(135deg, hsl(${hue} 52% 52%${head}), hsl(${
    (hue + 38) % 360
  } 48% 42%${tail}))`;
}

export interface CoverTileViewProps {
  /** Resolved cover URL. */
  readonly src: string;
  /** The book's stable hue, 0-359. */
  readonly hue: number;
  readonly size: number | string;
  readonly onImageError: (image: HTMLImageElement) => void;
}

/** A square book-cover tile: the real cover image when present, else the
 *  hue-keyed gradient + headphones glyph. Shared by the now-playing surfaces
 *  (popup, playback sheet) so a book looks identical everywhere. */
export function CoverTileView(
  { src, hue, size, onImageError }: CoverTileViewProps,
): React.JSX.Element {
  return (
    <Box
      sx={{
        width: size,
        height: size,
        borderRadius: 1.5,
        overflow: "hidden",
        position: "relative",
        flexShrink: 0,
        background: hueGradient(hue),
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
      }}
    >
      <AudiobookIcon
        sx={{
          // Scale the fallback glyph down for small tiles (a now-playing row).
          fontSize: typeof size === "number" && size < 48 ? Math.round(size * 0.55) : "3rem",
          color: "rgba(255,255,255,0.92)",
        }}
      />
      <Box
        component="img"
        src={src}
        alt=""
        onError={(event: SyntheticEvent<HTMLImageElement>) => onImageError(event.currentTarget)}
        sx={{
          position: "absolute",
          inset: 0,
          width: "100%",
          height: "100%",
          objectFit: "cover",
        }}
      />
    </Box>
  );
}

export interface ShelfCardArtworkViewProps {
  /** Resolved URL of the compact backdrop rendition. */
  readonly src: string;
  /** The book's stable hue, 0-359. */
  readonly hue: number;
  readonly onImageError: (image: HTMLImageElement) => void;
}

/** Purpose-built wide artwork for a shelf card. A uniform theme-paper veil makes
 *  the whole card read as one material; a high-opacity static wash protects text
 *  without creating the old opaque-left / clear-right split. No filters or
 *  backdrop blur: shelf artwork must remain cheap to composite while scrolling. */
export function ShelfCardArtworkView(
  { src, hue, onImageError }: ShelfCardArtworkViewProps,
): React.JSX.Element {
  return (
    <Box
      aria-hidden="true"
      sx={{
        position: "absolute",
        inset: 0,
        overflow: "hidden",
        pointerEvents: "none",
      }}
    >
      <Box
        component="img"
        src={src}
        alt=""
        loading="lazy"
        decoding="async"
        onError={(event: SyntheticEvent<HTMLImageElement>) => onImageError(event.currentTarget)}
        sx={{
          position: "absolute",
          inset: 0,
          width: "100%",
          height: "100%",
          objectFit: "cover",
          objectPosition: "center",
        }}
      />
      <Box
        sx={{
          position: "absolute",
          inset: 0,
          background: (theme) =>
            `${
              hueGradient(
                hue,
                theme.palette.mode === "dark" ? 0.1 : 0.07,
              )
            }, linear-gradient(180deg, ${
              alpha(
                theme.palette.background.paper,
                theme.palette.mode === "dark" ? 0.86 : 0.9,
              )
            } 0%, ${
              alpha(
                theme.palette.background.paper,
                theme.palette.mode === "dark" ? 0.8 : 0.84,
              )
            } 34%, ${
              alpha(
                theme.palette.background.paper,
                theme.palette.mode === "dark" ? 0.76 : 0.8,
              )
            } 100%)`,
        }}
      />
    </Box>
  );
}
