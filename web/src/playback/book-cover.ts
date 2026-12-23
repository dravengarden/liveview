import { useAtomValue } from "@effect/atom-react";
import type { CoverTileViewProps } from "@/ui/CoverTile.view.tsx";
import { coverHue } from "./artwork.domain.ts";
import { artwork } from "./playback.model.ts";

/** A book's cover for `CoverTileView`, from the content replica. */
export function useBookCover(slug: string): Omit<CoverTileViewProps, "size"> {
  const { coverSrc, recoverCover } = useAtomValue(artwork);
  return {
    src: coverSrc(slug),
    hue: coverHue(slug),
    onImageError: (image) => recoverCover(image, slug),
  };
}
