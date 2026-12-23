import { canvas, frame, section } from "@construct/core/canvas";
import * as Bar from "./reader-bar.stories.tsx";
import * as Content from "./content.stories.tsx";
import * as Contents from "./contents.stories.tsx";
import * as Notice from "./notice.stories.tsx";
import * as Shortcuts from "./shortcuts.stories.tsx";

const phone = { device: "iphone18Pro" } as const;
const tablet = { device: "ipadPro11" } as const;

export default canvas({
  title: "Reader",
  sections: [
    section("App bar", [
      frame("Text and audiobook", Bar.BothEditions, phone),
      frame("Text and audiobook, dark", Bar.BothEditions, { ...phone, theme: "dark" }),
      frame("Text only", Bar.Text, phone),
      frame("Reading aloud", Bar.Speaking, phone),
      frame("Audiobook page", Bar.Audiobook, phone),
      frame("Nothing open", Bar.Empty, phone),
      frame("Chapter not in the contents", Bar.ChapterUnknown, phone),
      frame("Not translated", Bar.NotTranslated, phone),
      frame("Long titles", Bar.LongTitles, phone),
      frame("Long text", Bar.LongLabels, phone),
    ]),
    section("Notices", [
      frame("Position synced", Notice.Synced, phone),
      frame("No audiobook", Notice.AudiobookMissing, phone),
      frame("No audiobook, 中文", Notice.AudiobookMissing, { ...phone, fixture: "chinese" }),
      frame("Nothing to tell", Notice.Empty, phone),
      frame("Long text", Notice.Long, phone),
      frame("Dismissed", Notice.Dismissed, phone),
    ]),
    section("Chapter", [
      frame("Chapter", Content.Chapter, phone),
      frame("Chapter, dark", Content.Chapter, { ...phone, theme: "dark" }),
      frame("Chapter, 中文", Content.Chapter, { ...phone, fixture: "chinese" }),
      frame("Chapter, iPad", Content.Chapter, tablet),
      frame("Empty chapter", Content.ChapterEmpty, phone),
      frame("Huge chapter", Content.ChapterHuge, phone),
      frame("Loading", Content.ChapterLoading, phone),
      frame("Offline", Content.Offline, phone),
      frame("Failed", Content.LoadFailed, phone),
      frame("Failed, long text", Content.LoadFailedLongText, phone),
      frame("Nothing open", Content.NoSelection, phone),
    ]),
    section("Documents", [
      frame("CSV", Content.Csv, phone),
      frame("CSV, empty", Content.CsvEmpty, phone),
      frame("CSV, huge", Content.CsvHuge, phone),
      frame("JSON", Content.Json, phone),
      frame("JSON, empty", Content.JsonEmpty, phone),
      frame("JSON, huge", Content.JsonHuge, phone),
      frame("JSON, broken", Content.JsonBroken, phone),
      frame("LaTeX", Content.Latex, phone),
      frame("LaTeX, dark", Content.Latex, { ...phone, theme: "dark" }),
      frame("LaTeX, empty", Content.LatexEmpty, phone),
      frame("LaTeX, huge", Content.LatexHuge, phone),
      frame("LaTeX without its library", Content.LatexSource, phone),
      frame("Typst", Content.Typst, phone),
      frame("Typst, empty", Content.TypstEmpty, phone),
      frame("Typst, huge", Content.TypstHuge, phone),
      frame("Excalidraw", Content.Excalidraw, phone),
      frame("Excalidraw, unavailable", Content.ExcalidrawUnavailable, phone),
      frame("Excalidraw, broken", Content.ExcalidrawBroken, phone),
      frame("Image", Content.Image, phone),
      frame("HTML", Content.Html, phone),
      frame("PDF", Content.Pdf, phone),
      frame("Unsupported type", Content.Unsupported, phone),
    ]),
    section("Interactive View", [
      frame("Interactive", Content.Interactive, phone),
      frame("Interactive, dark", Content.Interactive, { ...phone, theme: "dark" }),
      frame("Interactive, iPad", Content.Interactive, tablet),
      frame("After a change", Content.InteractiveChanged, phone),
      frame("Interactive, empty", Content.InteractiveEmpty, phone),
      frame("Interactive, huge", Content.InteractiveHuge, phone),
      frame("Interactive, broken", Content.InteractiveBroken, phone),
      frame("Written for a newer reader", Content.InteractiveNewer, phone),
    ]),
    section("Contents", [
      frame("Contents", Contents.Short, phone),
      frame("Contents, dark", Contents.Short, { ...phone, theme: "dark" }),
      frame("Playing", Contents.Playing, phone),
      frame("Offline chapters", Contents.Offline, phone),
      frame("All folders open", Contents.AllOpen, phone),
      frame("Contents, empty", Contents.Empty, phone),
      frame("Contents, huge", Contents.Huge, phone),
      frame("Contents, long text", Contents.LongLabels, phone),
      frame("Contents, 中文", Contents.Short, { ...phone, fixture: "chinese" }),
    ]),
    section("Shortcuts", [
      frame("Apple keyboard", Shortcuts.Apple, tablet),
      frame("Other keyboard", Shortcuts.Other, tablet),
      frame("Shortcuts, long text", Shortcuts.LongLabels, tablet),
    ]),
  ],
});
