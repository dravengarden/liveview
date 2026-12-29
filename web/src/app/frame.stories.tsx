import { scene } from "@construct/core";
import type { ReactNode } from "react";
import { BookOpen, OnShelf } from "@/reader/reader.fixtures.ts";
import preview from "../../.construct/preview.tsx";
import { FrameConnector } from "./frame.connector.tsx";

const box = (text: string, lines = 1): ReactNode => (
  <div style={{ flex: 1, overflow: "auto", padding: 16 }}>
    {Array.from({ length: lines }, (_, i) => <p key={i}>{text}</p>)}
  </div>
);

const meta = preview.meta({
  title: "App/Frame",
  component: FrameConnector,
  args: { banner: null, shelf: () => box("The shelf"), reader: box("The open book") },
});
export default meta;

export const Shelf = meta.story({
  ...scene({ fixtureName: "on-shelf", fixtures: OnShelf }),
});
export const Book = meta.story({
  ...scene({ fixtureName: "book-open", fixtures: BookOpen }),
});
export const Banner = meta.story({
  args: { banner: <div role="status">The server is out of reach</div> },
  ...scene({ fixtureName: "on-shelf", fixtures: OnShelf }),
});
export const Empty = meta.story({
  args: { shelf: () => null },
  ...scene({ fixtureName: "on-shelf", fixtures: OnShelf }),
  tags: ["scene", "renders-nothing"],
});
/** The screen never scrolls; the surface in it does. */
export const Huge = meta.story({
  args: { shelf: () => box("The shelf", 500) },
  ...scene({ fixtureName: "on-shelf", fixtures: OnShelf }),
});
