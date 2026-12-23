import { useAtomValue } from "@effect/atom-react";
import type { ReactNode } from "react";
import { ShelfCardArtworkView } from "@/ui/CoverTile.view.tsx";
import { coverHue } from "./artwork.domain.ts";
import { artwork } from "./playback.model.ts";

/** Wide shelf-card artwork bound to the compact backdrop rendition. */
export function ShelfCardArtworkConnector(
  { slug, hasBackdrop }: { readonly slug: string; readonly hasBackdrop: boolean },
): ReactNode {
  const { cardBackdropSrc, recoverCardBackdrop } = useAtomValue(artwork);
  if (!hasBackdrop) return null;
  return (
    <ShelfCardArtworkView
      src={cardBackdropSrc(slug)}
      hue={coverHue(slug)}
      onImageError={(image) => {
        if (!recoverCardBackdrop(image, slug)) image.style.display = "none";
      }}
    />
  );
}
