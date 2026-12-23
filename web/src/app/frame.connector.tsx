import { useAtomValue } from "@effect/atom-react";
import type { ReactNode } from "react";
import { goToPlaying, openSlug, readerNavigation, readerPage } from "@/reader/reader.model.ts";
import { FrameView, ShelfLayerView } from "./frame.view.tsx";
import { useNavbarAtBottom } from "./navbar-position.ts";

/** What the shelf's screen is given. */
export interface ShelfSlotProps {
  /** The shelf is in front; it stays mounted behind an open book. */
  readonly shown: boolean;
  readonly navbarAtBottom: boolean;
  readonly onOpen: (slug: string, rendition?: string) => void;
  readonly onGoToPlaying: () => void;
}

/** Keep the functions stable: a new one renders its whole screen. */
export interface FrameConnectorProps {
  readonly banner: ReactNode;
  readonly shelf: (props: ShelfSlotProps) => ReactNode;
  /** Mounted only while a book is open. */
  readonly reader: ReactNode;
}

/** The view stack: the bookshelf, and the open book over it. It renders only when
 *  a book is opened or closed, or the screen changes tier. */
export function FrameConnector({ banner, shelf, reader }: FrameConnectorProps): ReactNode {
  const navbarAtBottom = useNavbarAtBottom();
  const { statusBarTap } = useAtomValue(readerPage);
  const { enterBook } = useAtomValue(readerNavigation);
  const onGoToPlaying = useAtomValue(goToPlaying);
  const shown = useAtomValue(openSlug) === null;
  return (
    <FrameView navbarAtBottom={navbarAtBottom} statusBarTap={statusBarTap} banner={banner}>
      <ShelfLayerView shown={shown}>
        {shelf({ shown, navbarAtBottom, onOpen: enterBook, onGoToPlaying })}
      </ShelfLayerView>
      {!shown && reader}
    </FrameView>
  );
}
