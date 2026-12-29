import { emptyFixture, scene } from "@construct/core";
import { Button } from "@mui/material";
import type { Decorator } from "@construct/react/story";
import { useState } from "react";
import { ShellLabelsConnector } from "@/i18n/i18n.connector.tsx";
import { Verbose } from "@/i18n/i18n.fixtures.ts";
import preview from "../../.construct/preview.tsx";
import { ImageLightbox, type ImageLightboxProps } from "./image-lightbox.frame.tsx";
import { BROKEN_FIGURE, GALLERY, HUGE_GALLERY, ONE_FIGURE } from "./shell.fixtures.ts";

/** A page that keeps the open figure and can open it again. */
const figures: Decorator<ImageLightboxProps> = (Story, { args }) => {
  // The Story keeps the args a decorator passes on, so remember the first ones.
  const [first] = useState(args.index);
  const [index, setIndex] = useState(first);
  return (
    <main style={{ height: "100dvh", padding: 16 }}>
      <Button onClick={() => setIndex(first)}>Open the figure</Button>
      <Story args={{ ...args, index, onIndex: setIndex, onClose: () => setIndex(null) }} />
    </main>
  );
};

const meta = preview.meta({
  title: "Shell/Lightbox",
  component: ImageLightbox,
  args: { images: GALLERY, index: 0, onIndex: () => undefined, onClose: () => undefined },
  decorators: [figures],
});
export default meta;

export const Gallery = meta.story({
  ...scene({ fixtureName: "no-services", fixtures: emptyFixture() }),
  args: { index: 1 },
});
export const Single = meta.story({
  ...scene({ fixtureName: "no-services", fixtures: emptyFixture() }),
  args: { images: ONE_FIGURE },
});
/** Nothing to show keeps the lightbox closed. */
export const Empty = meta.story({
  ...scene({ fixtureName: "no-services", fixtures: emptyFixture() }),
  args: { images: [] },
});
export const Huge = meta.story({
  ...scene({ fixtureName: "no-services", fixtures: emptyFixture() }),
  args: { images: HUGE_GALLERY, index: 124 },
});
export const Broken = meta.story({
  ...scene({ fixtureName: "no-services", fixtures: emptyFixture() }),
  args: { images: BROKEN_FIGURE },
});
export const LongLabels = meta.story({
  ...scene({ fixtureName: "verbose", fixtures: Verbose }),
  render: (args) => (
    <ShellLabelsConnector>
      <ImageLightbox {...args} />
    </ShellLabelsConnector>
  ),
});
