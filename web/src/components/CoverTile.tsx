import {
  cardBackdropSrc,
  coverSrc,
  recoverCardBackdropImage,
  recoverCoverImage,
} from "@/native-sync";
import { CoverTileView, ShelfCardArtworkView } from "@/ui/CoverTile.view.tsx";

/** Stable hue from a slug, so a coverless book still reads as itself
 *  everywhere. */
function coverHue(slug: string): number {
  let h = 0;
  for (let i = 0; i < slug.length; i++) h = (h * 31 + slug.charCodeAt(i)) | 0;
  return Math.abs(h) % 360;
}

/** A square book-cover tile bound to the content replica's cover URL. */
export function CoverTile({
  slug,
  size,
}: {
  slug: string;
  hasCover: boolean;
  size: number | string;
}): React.JSX.Element {
  return (
    <CoverTileView
      src={coverSrc(slug)}
      hue={coverHue(slug)}
      size={size}
      onImageError={(image) => recoverCoverImage(image, slug)}
    />
  );
}

/** Wide shelf-card artwork bound to the compact backdrop rendition. */
export function ShelfCardArtwork(
  { slug, hasBackdrop }: {
    slug: string;
    hasBackdrop: boolean;
  },
): React.JSX.Element | null {
  if (!hasBackdrop) return null;
  return (
    <ShelfCardArtworkView
      src={cardBackdropSrc(slug)}
      hue={coverHue(slug)}
      onImageError={(image) => {
        if (!recoverCardBackdropImage(image, slug)) image.style.display = "none";
      }}
    />
  );
}
