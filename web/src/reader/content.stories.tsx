import { composeFixtures, scene, scriptPlay, step } from "@construct/core";
import type { StoryContext } from "@construct/react/story";
import { Verbose } from "@/i18n/i18n.fixtures.ts";
import preview from "../../.construct/preview.tsx";
import { ContentConnector } from "./content.connector.tsx";
import {
  BrokenExcalidraw,
  BrokenInteractive,
  BrokenJson,
  ChapterFailed,
  ChapterOffline,
  ChapterUnreadable,
  CsvDocument,
  EmptyChapter,
  EmptyCsv,
  EmptyExcalidraw,
  EmptyInteractive,
  EmptyJson,
  EmptyLatex,
  EmptyTypst,
  ExcalidrawDocument,
  HtmlDocument,
  HugeChapter,
  HugeCsv,
  HugeInteractive,
  HugeJson,
  HugeLatex,
  HugeTypst,
  ImageDocument,
  InteractiveDocument,
  JsonDocument,
  LatexDocument,
  LatexWithoutTypesetter,
  LoadingChapter,
  LegacyChapter,
  IncompleteChapter,
  StaticChapter,
  NewerInteractive,
  NothingOpen,
  OpenChapter,
  PdfDocument,
  TypstDocument,
  UnknownDocument,
} from "./reader.fixtures.ts";

const none = (): null => null;

const meta = preview.meta({
  title: "Reader/Content",
  component: ContentConnector,
  args: { playbackBar: none, scrollToTop: none, navbarAtBottom: false },
  // The reader's page: a column as tall as the window that its viewer fills.
  decorators: [(Story) => (
    <div style={{ height: "100dvh", display: "flex", flexDirection: "column" }}>
      <Story />
    </div>
  )],
});
export default meta;

export const Chapter = meta.story({
  ...scene({
    fixtureName: "chapter",
    fixtures: OpenChapter,
    failures: { offline: ChapterOffline, failed: ChapterFailed, unreadable: ChapterUnreadable },
  }),
});
export const ChapterEmpty = meta.story({
  ...scene({ fixtureName: "empty-chapter", fixtures: EmptyChapter }),
  tags: ["scene", "renders-nothing"],
});
export const ChapterHuge = meta.story({
  ...scene({ fixtureName: "huge-chapter", fixtures: HugeChapter }),
});
export const ChapterLoading = meta.story({
  ...scene({ fixtureName: "loading-chapter", fixtures: LoadingChapter }),
});
export const Legacy = meta.story({
  ...scene({ fixtureName: "version-one", fixtures: LegacyChapter }),
});
export const Incomplete = meta.story({
  ...scene({ fixtureName: "incomplete-download", fixtures: IncompleteChapter }),
});
export const BrokenComponent = meta.story({
  ...scene({ fixtureName: "broken-component", fixtures: StaticChapter }),
});
export const Offline = meta.story({
  ...scene({ fixtureName: "offline", fixtures: ChapterOffline }),
});
export const LoadFailed = meta.story({
  ...scene({ fixtureName: "failed", fixtures: ChapterFailed }),
});
export const Unreadable = meta.story({
  ...scene({ fixtureName: "unreadable", fixtures: ChapterUnreadable }),
});
export const LoadFailedLongText = meta.story({
  ...scene({ fixtureName: "verbose-failed", fixtures: composeFixtures([ChapterFailed, Verbose]) }),
});
export const NoSelection = meta.story({
  ...scene({ fixtureName: "nothing-open", fixtures: NothingOpen }),
});

export const Csv = meta.story({ ...scene({ fixtureName: "csv", fixtures: CsvDocument }) });
export const CsvEmpty = meta.story({ ...scene({ fixtureName: "empty-csv", fixtures: EmptyCsv }) });
export const CsvHuge = meta.story({ ...scene({ fixtureName: "huge-csv", fixtures: HugeCsv }) });

export const Json = meta.story({ ...scene({ fixtureName: "json", fixtures: JsonDocument }) });
export const JsonEmpty = meta.story({
  ...scene({ fixtureName: "empty-json", fixtures: EmptyJson }),
  tags: ["scene", "renders-nothing"],
});
export const JsonHuge = meta.story({ ...scene({ fixtureName: "huge-json", fixtures: HugeJson }) });
export const JsonBroken = meta.story({
  ...scene({ fixtureName: "broken-json", fixtures: BrokenJson }),
});

export const Latex = meta.story({
  ...scene({
    fixtureName: "latex",
    fixtures: LatexDocument,
    failures: { "no-typesetter": LatexWithoutTypesetter },
  }),
});
export const LatexEmpty = meta.story({
  ...scene({ fixtureName: "empty-latex", fixtures: EmptyLatex }),
});
export const LatexHuge = meta.story({
  ...scene({ fixtureName: "huge-latex", fixtures: HugeLatex }),
});
export const LatexSource = meta.story({
  ...scene({ fixtureName: "latex-source", fixtures: LatexWithoutTypesetter }),
});

export const Typst = meta.story({ ...scene({ fixtureName: "typst", fixtures: TypstDocument }) });
export const TypstEmpty = meta.story({
  ...scene({ fixtureName: "empty-typst", fixtures: EmptyTypst }),
});
export const TypstHuge = meta.story({
  ...scene({ fixtureName: "huge-typst", fixtures: HugeTypst }),
});

export const Excalidraw = meta.story({
  ...scene({ fixtureName: "excalidraw", fixtures: ExcalidrawDocument }),
});
export const ExcalidrawUnavailable = meta.story({
  ...scene({ fixtureName: "empty-excalidraw", fixtures: EmptyExcalidraw }),
});
export const ExcalidrawBroken = meta.story({
  ...scene({ fixtureName: "broken-excalidraw", fixtures: BrokenExcalidraw }),
});

export const Image = meta.story({ ...scene({ fixtureName: "image", fixtures: ImageDocument }) });
export const Html = meta.story({ ...scene({ fixtureName: "html", fixtures: HtmlDocument }) });
export const Pdf = meta.story({ ...scene({ fixtureName: "pdf", fixtures: PdfDocument }) });
export const Unsupported = meta.story({
  ...scene({ fixtureName: "unknown-type", fixtures: UnknownDocument }),
});

export const Interactive = meta.story({
  ...scene({ fixtureName: "interactive", fixtures: InteractiveDocument }),
});
export const InteractiveChanged = meta.story({
  ...scene({ fixtureName: "interactive-changed", fixtures: InteractiveDocument }),
  play: scriptPlay<StoryContext>(
    step("raise the limit", async ({ canvas, userEvent }) => {
      const slider = canvas.getByRole("slider");
      slider.focus();
      await userEvent.keyboard("{ArrowRight}");
    }),
  ),
});
export const InteractiveEmpty = meta.story({
  ...scene({ fixtureName: "empty-interactive", fixtures: EmptyInteractive }),
  tags: ["scene", "renders-nothing"],
});
export const InteractiveHuge = meta.story({
  ...scene({ fixtureName: "huge-interactive", fixtures: HugeInteractive }),
});
export const InteractiveBroken = meta.story({
  ...scene({ fixtureName: "broken-interactive", fixtures: BrokenInteractive }),
});
export const InteractiveNewer = meta.story({
  ...scene({ fixtureName: "newer-interactive", fixtures: NewerInteractive }),
});
