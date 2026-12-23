import { useAtomValue } from "@effect/atom-react";
import type { ReactNode } from "react";
import { goToPlaying, playingElsewhere } from "@/reader/reader.model.ts";

/** Gives `children` the way to what is playing, unless it is already on screen. */
export function GoToPlayingConnector(
  { children }: { readonly children: (goTo: (() => void) | undefined) => ReactNode },
): ReactNode {
  const goTo = useAtomValue(goToPlaying);
  return children(useAtomValue(playingElsewhere) ? goTo : undefined);
}
