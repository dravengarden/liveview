import { scene } from "@construct/core";
import { BookOpen, BookReadAloud, PlayingOnShelf } from "@/reader/reader.fixtures.ts";
import preview from "../../.storybook/preview.tsx";
import { GoToPlayingConnector } from "./go-to-playing.connector.tsx";

const meta = preview.meta({
  title: "App/Go to playing",
  component: GoToPlayingConnector,
  args: {
    children: (goTo) =>
      goTo ? <button type="button" onClick={goTo}>Go to what is playing</button> : <p>Nowhere to go</p>,
  },
});
export default meta;

export const Elsewhere = meta.story({
  ...scene({ fixtureName: "playing-on-shelf", fixtures: PlayingOnShelf }),
});
export const AlreadyThere = meta.story({
  ...scene({ fixtureName: "read-aloud", fixtures: BookReadAloud }),
});
export const Empty = meta.story({
  ...scene({ fixtureName: "nothing-playing", fixtures: BookOpen }),
});
