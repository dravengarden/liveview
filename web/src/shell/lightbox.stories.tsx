import { scene } from "@construct/core";
import { Button } from "@mui/material";
import { type ComponentProps, type ReactNode, useState } from "react";
import { ShellLabelsConnector } from "@/i18n/i18n.connector.tsx";
import { English, Verbose } from "@/i18n/i18n.fixtures.ts";
import preview from "#storybook/preview.tsx";
import { ImageLightbox } from "./image-lightbox.tsx";
import { BROKEN_FIGURE, GALLERY, HUGE_GALLERY, ONE_FIGURE } from "./shell.fixtures.ts";

const meta = preview.meta({ title: "Shell/Lightbox", component: ShellLabelsConnector });
export default meta;

function Figures(
  { images, start = 0 }: {
    readonly images: ComponentProps<typeof ImageLightbox>["images"];
    readonly start?: number;
  },
): ReactNode {
  const [index, setIndex] = useState<number | null>(start);
  return (
    <main style={{ height: "100dvh", padding: 16 }}>
      <Button onClick={() => setIndex(start)}>Open the figure</Button>
      <ImageLightbox images={images} index={index} onIndex={setIndex} onClose={() => setIndex(null)} />
    </main>
  );
}

export const Gallery = meta.story({
  ...scene({ fixtureName: "english", fixtures: English }),
  args: { children: <Figures images={GALLERY} start={1} /> },
});
export const Single = meta.story({
  ...scene({ fixtureName: "english", fixtures: English }),
  args: { children: <Figures images={ONE_FIGURE} /> },
});
/** Nothing to show keeps the lightbox closed. */
export const Empty = meta.story({
  ...scene({ fixtureName: "english", fixtures: English }),
  args: { children: <Figures images={[]} /> },
});
export const Huge = meta.story({
  ...scene({ fixtureName: "english", fixtures: English }),
  args: { children: <Figures images={HUGE_GALLERY} start={124} /> },
});
export const Broken = meta.story({
  ...scene({ fixtureName: "english", fixtures: English }),
  args: { children: <Figures images={BROKEN_FIGURE} /> },
});
export const LongLabels = meta.story({
  ...scene({ fixtureName: "verbose", fixtures: Verbose }),
  args: { children: <Figures images={GALLERY} /> },
});
