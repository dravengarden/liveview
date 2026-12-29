// The content area of the reader: one chapter in the viewer its type needs, the
// pager under it, and the read-aloud transport over it.

import { useAtomSet, useAtomValue } from "@effect/atom-react";
import {
  lazy,
  memo,
  type ReactNode,
  type RefObject,
  Suspense,
  useEffect,
  useMemo,
  useState,
} from "react";
import { createPortal } from "react-dom";
import {
  BlocksView,
  DocumentAlert,
  DocumentPage,
} from "@/components/viewers/interactive-view/blocks.view.tsx";
import { mountDocument } from "@/components/viewers/interactive-view/interactive-view.model.ts";
import { parseInteractiveDocument } from "@/components/viewers/interactive-view/resolve.domain.ts";
import type { Document } from "liveview-renderer/expression";
import { ImageView } from "@/components/viewers/ImageViewer.view.tsx";
import { JsonView } from "@/components/viewers/JsonViewer.view.tsx";
import { i18n } from "@/i18n/i18n.model.ts";
import { readingLayout } from "@/settings/settings.model.ts";
import { ImageLightbox } from "@/shell";
import type { FileType } from "@/types/content.domain";
import { READING_COLUMN_MAX } from "@/types/settings.domain";
import { ChapterPagerView } from "@/ui/ChapterPager.view.tsx";
import {
  article,
  articleEmbeds,
  articleFigures,
  articleHtml,
  articleMount,
  openFigure,
  readAlong,
  readAlongFollowing,
} from "./article.model.ts";
import {
  csvDocument,
  excalidrawDocument,
  jsonDocument,
  latexDocument,
  openFile,
  typstDocument,
} from "./documents.model.ts";
import { MarkdownArticle } from "./MarkdownArticle.view.tsx";
import {
  ChapterFailure,
  DocumentNotice,
  ReaderSkeleton,
  ViewerLoading,
} from "./placeholders.view.tsx";
import {
  narration,
  neighbours,
  openPath,
  pageResumes,
  readerChapter,
  readerNavigation,
  readerPage,
  readingAloud,
} from "./reader.model.ts";
import { useAudioTime } from "./useAudioTime.ts";

// Markdown (the common path), the tiny image/JSON viewers, and interactive-view
// (which markdown embeds) stay eager. The remaining rare file types are
// code-split out of the main bundle.
const PdfView = lazy(() =>
  import("@/components/viewers/PdfViewer.view.tsx").then((m) => ({ default: m.PdfView }))
);
const HtmlView = lazy(() =>
  import("@/components/viewers/HtmlViewer.view.tsx").then((m) => ({ default: m.HtmlView }))
);
const CsvView = lazy(() =>
  import("@/components/viewers/CsvViewer.view.tsx").then((m) => ({ default: m.CsvView }))
);
const ExcalidrawView = lazy(() =>
  import("@/components/viewers/ExcalidrawViewer.view.tsx").then((m) => ({
    default: m.ExcalidrawView,
  }))
);
const LatexView = lazy(() =>
  import("@/components/viewers/LatexViewer.view.tsx").then((m) => ({ default: m.LatexView }))
);
const TypstView = lazy(() =>
  import("@/components/viewers/TypstViewer.view.tsx").then((m) => ({ default: m.TypstView }))
);

/** The transport the reader shows while a page is read aloud in place. */
export type PlaybackBarSlot = (bar: {
  readonly navbarAtBottom: boolean;
  readonly follow: { readonly following: boolean; readonly onToggle: () => void };
}) => ReactNode;

/** Surfaces of other screens that the content area places. Keep the functions
 *  stable: a new one renders the whole content area. */
export interface ContentConnectorProps {
  readonly playbackBar: PlaybackBarSlot;
  /** The way back to the top of a long chapter. */
  readonly scrollToTop: (scroller: RefObject<HTMLElement | null>) => ReactNode;
  readonly navbarAtBottom: boolean;
}

/** Previous/next chapter footer of the reading content. */
export function ChapterPagerConnector(): ReactNode {
  const { t } = useAtomValue(i18n);
  const { openChapter } = useAtomValue(readerNavigation);
  const links = useAtomValue(neighbours);
  if (!links) return null;
  return (
    <ChapterPagerView
      prev={links.prev}
      next={links.next}
      prevLabel={t("reader.prevPage")}
      nextLabel={t("reader.nextPage")}
      onNavigate={(path) => openChapter(path, "pager")}
    />
  );
}

function MountedDocument({ doc }: { readonly doc: Document }): ReactNode {
  // Signals start from their `init`s on every mount, and are never shared.
  const [mounted] = useState(() => mountDocument(doc));
  return (
    <BlocksView
      blocks={useAtomValue(mounted.blocks)}
      plotVersions={useAtomValue(mounted.plotVersions)}
      onAction={useAtomSet(mounted.act)}
      resumes={useAtomValue(pageResumes)}
      coarsePointer={useAtomValue(readerPage).coarsePointer}
    />
  );
}

/** An Interactive View without page chrome: a document of its own, or a
 *  ` ```interactive-view ` fence in the prose flow. */
export function InteractiveViewConnector(
  { content }: { readonly content: string | null },
): ReactNode {
  const parsed = useMemo(() => parseInteractiveDocument(content), [content]);
  if (!parsed.ok) return <DocumentAlert message={parsed.message} />;
  return <MountedDocument key={content ?? ""} doc={parsed.doc} />;
}

/** Each interactive view portals into its placeholder: it stays in React's tree
 *  (theme + reliable commits) while its DOM anchor sits in the injected HTML,
 *  untouched by the imperative markdown passes. */
function Embeds(): ReactNode {
  return useAtomValue(articleEmbeds).map(({ json, element }, i) =>
    createPortal(<InteractiveViewConnector content={json} />, element, String(i))
  );
}

/** Moves the in-place highlight with the voice. It renders nothing, and is the
 *  only component of the article a clock tick reaches: the highlight is painted
 *  after the commit that shows the sentence, so it runs as an effect here. */
function NarrationClock(): ReactNode {
  const active = useAtomValue(readingAloud);
  const { currentTime } = useAudioTime(active);
  const frame = useAtomValue(narration);
  const { narrate } = useAtomValue(readAlong);
  useEffect(() => narrate({ ...frame, currentTime }), [narrate, frame, currentTime]);
  return null;
}

function Transport(
  { playbackBar, navbarAtBottom }: Pick<ContentConnectorProps, "playbackBar" | "navbarAtBottom">,
): ReactNode {
  const active = useAtomValue(readingAloud);
  const following = useAtomValue(readAlongFollowing);
  const { toggleFollow } = useAtomValue(readAlong);
  if (!active) return null;
  return playbackBar({ navbarAtBottom, follow: { following, onToggle: toggleFollow } });
}

function Lightbox(): ReactNode {
  const figures = useAtomValue(articleFigures);
  const index = useAtomValue(openFigure);
  const setIndex = useAtomSet(openFigure);
  return (
    <ImageLightbox
      images={figures as (typeof figures[number])[]}
      index={index}
      onIndex={setIndex}
      onClose={() => setIndex(null)}
    />
  );
}

function ArticleConnector(slot: ContentConnectorProps): ReactNode {
  const { html, published, documentKey } = useAtomValue(articleHtml);
  const { t } = useAtomValue(i18n);
  const labels = useMemo(() => ({
    contents: t("reader.inChapter"), search: t("reader.search"), missing: t("reader.noMatch"),
  }), [t]);
  const { contentMaxWidth, lineHeight } = useAtomValue(readingLayout);
  const { mountProgress, mountDocument, scroller } = useAtomValue(article);
  const hasPager = useAtomValue(neighbours) !== null;
  const { playbackBar, scrollToTop, navbarAtBottom } = slot;
  // Stable elements: the article renders when the chapter or layout changes,
  // never for what its slots show.
  const overlay = useMemo(() => (
    <>
      {scrollToTop(scroller)}
      <NarrationClock />
      <Transport playbackBar={playbackBar} navbarAtBottom={navbarAtBottom} />
    </>
  ), [scroller, scrollToTop, playbackBar, navbarAtBottom]);
  const embeds = useMemo(() => <Embeds />, []);
  const footer = useMemo(() => hasPager ? <ChapterPagerConnector /> : null, [hasPager]);
  return (
    <>
      <MarkdownArticle
        documentKey={documentKey}
        html={html}
        published={published}
        labels={labels}
        columnWidth={READING_COLUMN_MAX}
        contentMaxWidth={contentMaxWidth}
        lineHeight={lineHeight}
        mountArticle={useAtomValue(articleMount)}
        mountProgress={mountProgress}
        mountDocument={mountDocument}
        embeds={embeds}
        footer={footer}
        overlay={overlay}
      />
      {html && <Lightbox />}
    </>
  );
}

function Latex(): ReactNode {
  return <LatexView {...useAtomValue(latexDocument)} />;
}

function Excalidraw(): ReactNode {
  return <ExcalidrawView {...useAtomValue(excalidrawDocument)} />;
}

function Typst({ path }: { readonly path: string }): ReactNode {
  return <TypstView {...useAtomValue(typstDocument)} path={path} />;
}

function Csv(): ReactNode {
  return <CsvView table={useAtomValue(csvDocument)} />;
}

function Json(): ReactNode {
  return <JsonView text={useAtomValue(jsonDocument)} />;
}

function EmbeddedFile(
  { view: View, path }: {
    readonly view: typeof ImageView | typeof PdfView | typeof HtmlView;
    readonly path: string;
  },
): ReactNode {
  const { t } = useAtomValue(i18n);
  const file = useAtomValue(openFile);
  if (file.state === "loading") return <ViewerLoading />;
  if (file.state === "failed") return <DocumentNotice text={t("content.loadFailed")} />;
  return <View url={file.url} path={path} isolated={file.blob} />;
}

/** The viewer of each file type. Image, PDF and HTML load by path. */
function Viewer(
  { fileType, path, slot }: {
    readonly fileType: FileType;
    readonly path: string;
    readonly slot: ContentConnectorProps;
  },
): ReactNode {
  const { t } = useAtomValue(i18n);
  switch (fileType) {
    case "markdown":
      return <ArticleConnector {...slot} />;
    case "image":
      return <EmbeddedFile view={ImageView} path={path} />;
    case "pdf":
      return <EmbeddedFile view={PdfView} path={path} />;
    case "html":
      return <EmbeddedFile view={HtmlView} path={path} />;
    case "csv":
      return <Csv />;
    case "json":
      return <Json />;
    case "excalidraw":
      return <Excalidraw />;
    case "latex":
      return <Latex />;
    case "typst":
      return <Typst path={path} />;
    case "interactive-view":
      return <InteractivePage />;
    default:
      return <DocumentNotice text={t("content.unsupported", { type: fileType })} />;
  }
}

function InteractivePage(): ReactNode {
  const { content } = useAtomValue(readerChapter);
  return <DocumentPage columnWidth={READING_COLUMN_MAX}><InteractiveViewConnector content={content} /></DocumentPage>;
}

const FAILURE = {
  offline: "content.offline",
  failed: "content.loadFailed",
  unreadable: "content.unreadable",
} as const;

/** The open text chapter, or why it is not on screen. */
export const ContentConnector = memo(function ContentConnector(
  slot: ContentConnectorProps,
): ReactNode {
  const { t } = useAtomValue(i18n);
  const path = useAtomValue(openPath);
  const { retry } = useAtomValue(readerNavigation);
  const { contentMaxWidth } = useAtomValue(readingLayout);
  const { fileType, content, error } = useAtomValue(readerChapter);
  if (error) {
    return (
      <ChapterFailure
        text={t(FAILURE[error])}
        retryLabel={t("content.retry")}
        onRetry={retry}
      />
    );
  }
  if (path === null) return <DocumentNotice text={t("content.selectFile")} />;
  // A chapter is selected but its body hasn't arrived yet (`null` = still
  // fetching; `""` is a genuinely empty file and renders as empty, not a
  // skeleton). Image/PDF load by path and never wait.
  if (content === null && fileType !== "image" && fileType !== "pdf") {
    return <ReaderSkeleton contentMaxWidth={contentMaxWidth} columnWidth={READING_COLUMN_MAX} />;
  }
  return (
    <Suspense fallback={<ViewerLoading />}>
      <Viewer fileType={fileType} path={path} slot={slot} />
    </Suspense>
  );
});
