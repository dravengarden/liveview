import { test } from "bun:test";
import assert from "node:assert/strict";
import type { ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { CsvView } from "@/components/viewers/CsvViewer.view.tsx";
import { ImageView } from "@/components/viewers/ImageViewer.view.tsx";
import { JsonView } from "@/components/viewers/JsonViewer.view.tsx";
import { LatexView } from "@/components/viewers/LatexViewer.view.tsx";
import type { ContentsNode } from "./contents.domain.ts";
import { ContentsTree } from "./ContentsTree.view.tsx";
import { MarkdownArticle } from "./MarkdownArticle.view.tsx";
import { ChapterFailure } from "./placeholders.view.tsx";

const none = (): undefined => undefined;
const render = (element: ReactElement): string =>
  renderToStaticMarkup(element).replace(/<style[^>]*>.*?<\/style>/gs, "");

test("an article is one HTML node inside the reader's scroller", () => {
  const article = (html: string): string =>
    render(
      <MarkdownArticle
        html={html}
        columnWidth={900}
        contentMaxWidth={16}
        lineHeight={1.7}
        mountArticle={none}
        mountDocument={none}
        mountProgress={none}
        footer={<footer>pager</footer>}
        overlay={<aside>overlay</aside>}
      />,
    );
  assert.match(
    article("<p>one</p>"),
    /data-lv-scroller="reader"[^>]*><div class="markdown-body[^>]*><p>one<\/p><\/div><div[^>]*><footer>/,
  );
  // An empty chapter is an empty page without controls.
  assert.doesNotMatch(article(""), /data-lv-scroller|pager|overlay/);
});

test("a contents row marks where you are, what plays and what is out of reach", () => {
  const row = (path: string, more: Partial<ContentsNode> = {}): ContentsNode => ({
    path,
    label: `Title ${path}`,
    isDir: false,
    unavailable: false,
    audio: null,
    children: [],
    ...more,
  });
  const html = render(
    <ContentsTree
      nodes={[
        row("a"),
        row("b", { unavailable: true }),
        row("open", { isDir: true, children: [row("open/c")] }),
        row("closed", { isDir: true, children: [row("closed/d")] }),
        row("e", {
          audio: { current: true, detail: "Ready", failed: false, cache: { state: "cached", label: "Saved" } },
        }),
      ]}
      bookMode
      currentPath="a"
      playingPath="e"
      expandedPaths={new Set(["open"])}
      onSelect={none}
      onToggle={none}
      clock={<time>0:42</time>}
      mountList={none}
      header={null}
      stamps=""
    />,
  );
  assert.equal(html.match(/aria-current="page"/g)?.length, 1);
  assert.match(html, /data-path="a"[^>]*aria-current="page"|aria-current="page"[^>]*data-path="a"/);
  assert.equal(html.match(/data-lv-offline-unavailable/g)?.length, 1);
  assert.match(html, /data-path="open\/c"/);
  assert.doesNotMatch(html, /data-path="closed\/d"/);
  assert.equal(html.match(/<time>/g)?.length, 1);
  assert.equal(html.match(/GraphicEqIcon/g)?.length, 1);
  assert.match(html, /data-audio-cache="cached"[^>]*> · Saved/);
});

test("document viewers show their finished values", () => {
  assert.match(render(<CsvView table={null} />), /No data/);
  const table = render(<CsvView table={{ header: ["H"], rows: [["<b>"]] }} />);
  assert.match(table, /<th[^>]*>H<\/th>/);
  assert.match(table, /&lt;b&gt;/);
  assert.match(render(<JsonView text='{"a": 1}' />), /&quot;a&quot;: 1/);
  assert.match(render(<ImageView url="/x.png" path="x.png" />), /<img[^>]*src="\/x\.png"[^>]*alt="x\.png"/);
  assert.match(render(<LatexView state="raw" source="\\x" />), /KaTeX not loaded/);
  assert.match(render(<LatexView state="ready" html="<h2>T</h2>" dark={false} />), /<h2>T<\/h2>/);
});

test("a chapter that failed offers one retry", () => {
  const html = render(<ChapterFailure text="Offline" retryLabel="Retry" onRetry={none} />);
  assert.match(html, /Offline/);
  assert.equal(html.match(/<button/g)?.length, 1);
});
