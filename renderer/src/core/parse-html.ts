// Raw HTML to the typed document. A browser's parser reads it, and only what a
// rule here names gets through, so the page never holds the author's own mark-up.
//
// Markdown cuts HTML into pieces with other content between them. All pieces of a
// container are parsed together, with an empty element standing for each part that
// Markdown has already read. If the parser loses one of those, no piece is
// trusted, and all of them are shown as typed.

import { type DefaultTreeAdapterTypes, parseFragment } from "parse5";
import { canonicalText } from "./canonical-text.domain.ts";
import { readDrawing } from "./drawing.ts";
import type { Align, SourceBlock as Block, ContainerTag, Inline, InlineTag, RawBlock, ListItem, TableCell, TableRow } from "./model.domain.ts";
import type { Place, Report } from "./problem.domain.ts";
import { settleText } from "./settle-text.domain.ts";
import { lastUpTo } from "./sorted.domain.ts";
import type { Units } from "./units.ts";

type Element = DefaultTreeAdapterTypes.Element;
type Node = DefaultTreeAdapterTypes.ChildNode;

export type Piece =
  | { readonly kind: "html"; readonly html: string; readonly placeOf: (offset: number) => Place }
  | { readonly kind: "blocks"; readonly read: () => readonly Block[] }
  | { readonly kind: "content"; readonly literal?: string; readonly read: () => readonly Inline[] };

export interface HtmlReader {
  /** What stands among blocks. */
  readonly blocks: (pieces: readonly Piece[]) => readonly Block[];
  /** What stands inside a paragraph. */
  readonly content: (pieces: readonly Piece[]) => readonly Inline[];
}

interface Reading {
  readonly flow: (nodes: readonly Node[]) => readonly Block[];
  readonly phrasing: (nodes: readonly Node[]) => readonly Inline[];
  readonly nodes: readonly Node[];
}

const SAME_UNIT: Readonly<Record<string, "strong" | "emphasis" | "strike">> = {
  b: "strong", strong: "strong", i: "emphasis", em: "emphasis", s: "strike", del: "strike", strike: "strike",
};

const INLINE_TAGS: ReadonlySet<string> = new Set<InlineTag>([
  "abbr", "cite", "dfn", "ins", "kbd", "mark", "rp", "rt", "ruby", "samp", "small", "sub", "sup", "u", "var",
]);

/** Shown without the element: its look is the theme's, or it has none. */
const PLAIN_INLINE = new Set(["span", "font", "big", "label", "time", "bdi", "bdo", "picture", "source", "wbr"]);

/** Other elements that can stand inside a paragraph. */
const OTHER_INLINE = new Set(["a", "br", "code", "tt", "q", "img"]);

const PLAIN_BLOCK = new Set([
  "div", "center", "section", "article", "main", "header", "footer", "nav", "aside", "address", "hgroup",
]);

const CONTAINERS: ReadonlySet<string> = new Set<ContainerTag>([
  "details", "dd", "dl", "dt", "figcaption", "figure", "summary",
]);

const OTHER_BLOCK = new Set([
  "p", "h1", "h2", "h3", "h4", "h5", "h6", "ul", "ol", "li", "blockquote", "hr", "pre", "svg", "table", "caption",
  "colgroup", "col", "thead", "tbody", "tfoot", "tr", "th", "td",
]);

/** Taken out with everything inside. */
const REFUSED = new Set([
  "script", "style", "iframe", "object", "embed", "applet", "template", "noframes", "noembed", "frame", "link", "meta",
  "base", "plaintext", "xmp",
]);

/** Elements that end by themselves. */
const WITHOUT_END = new Set([
  "area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "param", "source", "track", "wbr", "p",
  "li", "dt", "dd", "tr", "td", "th", "thead", "tbody", "tfoot", "colgroup", "caption", "rt", "rp", "option",
]);

/** Attributes without an effect here. They go without a word. */
const SILENT = /^(?:class|target|rel|loading|decoding|role|lang|dir|xmlns|data-.*|aria-.*)$/;

const HTML = "http://www.w3.org/1999/xhtml";
const DEEPEST = 100;

const isKnown = (name: string): boolean =>
  isInline(name) || PLAIN_BLOCK.has(name) || CONTAINERS.has(name) || OTHER_BLOCK.has(name);

const isInline = (name: string): boolean =>
  Object.hasOwn(SAME_UNIT, name) || INLINE_TAGS.has(name) || PLAIN_INLINE.has(name) || OTHER_INLINE.has(name);

/** The name in `<name …>` or `</name>`; null for a comment or a declaration. */
const nameIn = (tag: string): string | null => /^<\/?([a-z][^\s/>]*)/i.exec(tag)?.[1]?.toLowerCase() ?? null;

export function createHtmlReader(units: Units, report: Report): HtmlReader {
  let drawings = 0;

  const asTyped = (html: string, place: Place): Block =>
    ({ kind: "paragraph", line: place.line, content: [{ kind: "code", text: html }] });

  const read = (pieces: readonly Piece[]): Reading | null => {
    const parsed = parse(pieces);
    if (parsed === null) {
      const first = pieces.find((piece) => piece.kind === "html");
      if (first) {
        report("stray-html", first.placeOf(0), "This HTML does not fit together, so it is shown as typed.");
      }
      return null;
    }
    for (const { name, offset, end } of parsed.strays) {
      const tag = `<${end ? "/" : ""}${name}>`;
      report(
        "stray-html",
        parsed.placeOf(offset),
        end ? `\`${tag}\` ends nothing.` : `\`${tag}\` has no end.`,
        name === "svg" ? "An HTML element inside, such as `<br>`, ends a drawing too early." : undefined,
      );
    }
    return createReading(parsed);
  };

  const createReading = ({ nodes, source, placeOf, standing }: Parsed): Reading => {
    const placeOfNode = (node: Node): Place => placeOf(node.sourceCodeLocation?.startOffset ?? 0);
    const lineOf = (node: Node): number => placeOfNode(node).line;

    /** Whether a node is a block, or holds one that must not be in a paragraph. */
    const isBlock = (node: Node): boolean => {
      if (!("tagName" in node)) return false;
      const piece = standing(node);
      if (piece) return piece.kind === "blocks";
      if (REFUSED.has(node.tagName)) return false;
      if (node.tagName === "svg") return true;
      if (isKnown(node.tagName) && !isInline(node.tagName)) return true;
      return node.childNodes.some(isBlock);
    };

    /** Reads the attributes in `used`, and says what is lost. */
    const attributes = (element: Element, used: readonly string[] = []): ReadonlyMap<string, string> => {
      const kept = new Map<string, string>();
      const lost: string[] = [];
      for (const { name, value } of element.attrs) {
        if (used.includes(name)) kept.set(name, value);
        else if (name.startsWith("on")) {
          report("unsafe-html", placeOfNode(element), `\`${name}\` would run a script.`);
        } else if (!SILENT.test(name)) lost.push(`\`${name}\``);
      }
      if (lost.length > 0) {
        report("html-attribute", placeOfNode(element), `\`<${element.tagName}>\` loses ${lost.join(", ")}.`);
      }
      return kept;
    };

    const refuse = ({ tagName }: Element, place: Place): void => {
      if (tagName === "style") {
        report("html-attribute", place, "`<style>` is left out.", "The look comes from the theme.");
      } else report("unsafe-html", place, `\`<${tagName}>\` is not allowed and is left out.`);
    };

    /** The tags of an element that nobody knows are most likely text. */
    const tagsAsTyped = (element: Element): readonly [readonly Inline[], readonly Inline[]] => {
      const at = element.sourceCodeLocation;
      const start = at?.startTag ?? at;
      report("unknown-element", placeOfNode(element), `\`<${element.tagName}>\` is not an element of a document.`, AS_TEXT);
      const code = (from?: number, to?: number): readonly Inline[] =>
        from === undefined ? [] : [{ kind: "code", text: source.slice(from, to) }];
      const startEnd = start && !at?.startTag ? tagEnd(source, start.startOffset) : start?.endOffset;
      return [code(start?.startOffset, startEnd), code(at?.endTag?.startOffset, at?.endTag?.endOffset)];
    };

    const phrasing = (nodes: readonly Node[]): readonly Inline[] => nodes.flatMap(unit);

    const unit = (node: Node): readonly Inline[] => {
      if ("value" in node) return [{ kind: "text", text: node.value.replace(/(?<![ \t\f])[ \t\f]*\n\s*/g, "\n") }];
      if (!("tagName" in node)) return [];
      const piece = standing(node);
      if (piece?.kind === "content" && piece.literal !== undefined) {
        for (let parent = node.parentNode; parent && "tagName" in parent; parent = parent.parentNode) {
          if (parent.tagName === "code" || parent.tagName === "tt") return [{ kind: "text", text: piece.literal }];
        }
      }
      if (piece) return piece.kind === "content" ? piece.read() : [];
      const { tagName } = node;
      const place = placeOfNode(node);
      if (REFUSED.has(tagName)) {
        refuse(node, place);
        return [];
      }
      if (!isKnown(tagName) || node.namespaceURI !== HTML) {
        const [start, end] = tagsAsTyped(node);
        return [...start, ...phrasing(node.childNodes), ...end];
      }
      const same = SAME_UNIT[tagName];
      if (same) {
        attributes(node);
        return [{ kind: same, children: phrasing(node.childNodes) }];
      }
      if (isInlineTag(tagName)) {
        const title = attributes(node, ["title"]).get("title");
        return [{ kind: "element", tag: tagName, ...(title ? { title } : {}), children: phrasing(node.childNodes) }];
      }
      switch (tagName) {
        case "br":
          attributes(node);
          return [{ kind: "break" }];
        case "code":
        case "tt":
          attributes(node);
          return [{ kind: "code", text: canonicalText(phrasing(node.childNodes)) }];
        case "q":
          attributes(node, ["cite"]);
          return [{ kind: "text", text: "“" }, ...phrasing(node.childNodes), { kind: "text", text: "”" }];
        case "a": {
          const given = attributes(node, ["href", "title"]);
          const children = phrasing(node.childNodes);
          const url = given.get("href");
          return url === undefined ? children : units.link({ url, title: given.get("title"), bare: false }, children, place);
        }
        case "img": {
          const given = attributes(node, ["src", "alt", "title", "width", "height"]);
          const width = pixels(given.get("width"));
          const height = pixels(given.get("height"));
          return [units.image(
            {
              url: given.get("src") ?? "",
              alt: given.get("alt") ?? null,
              title: given.get("title"),
              ...(width === null ? {} : { width }),
              ...(height === null ? {} : { height }),
            },
            textOf(node),
            place,
          )];
        }
        default:
          attributes(node, ["align", "srcset", "media", "type", "sizes"]);
          return phrasing(node.childNodes);
      }
    };

    const textOf = (node: Node): string =>
      source.slice(node.sourceCodeLocation?.startOffset ?? 0, node.sourceCodeLocation?.endOffset ?? 0);

    /** Blocks, with each run of text between them as a paragraph. */
    const flow = (nodes: readonly Node[]): readonly Block[] => {
      const blocks: Block[] = [];
      let run: Node[] = [];
      const endRun = (): void => {
        const content = settleText(trim(phrasing(run)));
        const first = run.find((node) => !("value" in node) || node.value.trim() !== "");
        if (first && content.length > 0) blocks.push(paragraph(lineOfText(first), content));
        run = [];
      };
      for (const node of nodes) {
        if (isBlock(node)) {
          endRun();
          blocks.push(...block(node));
        } else run.push(node);
      }
      endRun();
      return blocks;
    };

    const lineOfText = (node: Node): number => {
      const blank = "value" in node ? /^\s*/.exec(node.value)?.[0].length ?? 0 : 0;
      return placeOf((node.sourceCodeLocation?.startOffset ?? 0) + blank).line;
    };

    /** The text at the start of an element, then the blocks after it. */
    const parts = ({ childNodes }: Element): Pick<ListItem<RawBlock>, "content" | "blocks"> => {
      const first = childNodes.findIndex(isBlock);
      const end = first < 0 ? childNodes.length : first;
      return {
        content: settleText(trim(phrasing(childNodes.slice(0, end)))),
        blocks: flow(childNodes.slice(end)),
      };
    };

    const block = (node: Node): readonly Block[] => {
      if (!("tagName" in node)) return [];
      const piece = standing(node);
      if (piece) return piece.kind === "blocks" ? piece.read() : [];
      const { tagName, childNodes } = node;
      const line = lineOf(node);
      if (tagName === "svg") return drawing(node);
      if (!isKnown(tagName) || node.namespaceURI !== HTML) {
        const [start, end] = tagsAsTyped(node).map((content): readonly Block[] =>
          content.length === 0 ? [] : [{ kind: "paragraph", line, content }]
        );
        return [...start ?? [], ...flow(childNodes), ...end ?? []];
      }
      switch (tagName) {
        case "h1":
        case "h2":
        case "h3":
        case "h4":
        case "h5":
        case "h6": {
          const align = alignOf(attributes(node, ["align"]).get("align"));
          const { content, blocks } = parts(node);
          return aligned(align, line, [
            { kind: "heading", line, depth: DEPTHS[tagName], content },
            ...blocks,
          ]);
        }
        case "ul":
        case "ol": {
          const start = Number.parseInt(attributes(node, ["start", "type"]).get("start") ?? "1", 10);
          return [{
            kind: "list",
            line,
            start: tagName === "ul" ? null : Number.isSafeInteger(start) ? start : 1,
            items: childNodes.flatMap((child): readonly ListItem<RawBlock>[] => {
              if ("tagName" in child && child.tagName === "li") {
                attributes(child, ["value"]);
                return [{ line: lineOf(child), task: null, ...parts(child) }];
              }
              const blocks = flow([child]);
              return blocks.length === 0 ? [] : [{ line: lineOf(child), task: null, content: [], blocks }];
            }),
          }];
        }
        case "blockquote":
          attributes(node, ["cite"]);
          return [{ kind: "quote", line, blocks: flow(childNodes) }];
        case "hr":
          attributes(node);
          return [{ kind: "rule", line }];
        case "table":
          return table(node);
        case "pre":
          report("unsupported", placeOfNode(node), "A code block is not supported.");
          return [asTyped(textOf(node), placeOfNode(node))];
        default: {
          if (isContainerTag(tagName)) {
            const given = attributes(node, tagName === "details" ? ["open"] : []);
            const holdsText = tagName === "summary" || tagName === "figcaption" || tagName === "dt" || tagName === "dd";
            const { content, blocks } = holdsText ? parts(node) : { content: [], blocks: flow(childNodes) };
            return [{ kind: "container", line, tag: tagName, ...(given.has("open") ? { open: true } : {}), content, blocks }];
          }
          const align = tagName === "center" ? "center" : alignOf(attributes(node, ["align"]).get("align"));
          return aligned(align, line, flow(childNodes));
        }
      }
    };

    const drawing = (node: Element): readonly Block[] => {
      drawings += 1;
      return [{ kind: "drawing", line: lineOf(node), ...readDrawing(node, `svg-${drawings}-`, placeOfNode, report) }];
    };

    const table = (node: Element): readonly Block[] => {
      attributes(node, ["border", "cellpadding", "cellspacing", "align", "width"]);
      const captions: Block[] = [];
      const head: TableRow<RawBlock>[] = [];
      const rows: TableRow<RawBlock>[] = [];
      for (const part of node.childNodes) {
        if (!("tagName" in part)) continue;
        if (part.tagName === "caption") captions.push(...flow(part.childNodes));
        if (part.tagName !== "thead" && part.tagName !== "tbody" && part.tagName !== "tfoot") continue;
        for (const row of part.childNodes) {
          if (!("tagName" in row) || row.tagName !== "tr") continue;
          attributes(row, ["align", "valign"]);
          const cells = row.childNodes.flatMap(cell);
          const names = part.tagName === "thead" || (head.length + rows.length === 0 && cells.every(({ header }) => header));
          (names ? head : rows).push(cells);
        }
      }
      return [...captions, { kind: "table", line: lineOf(node), head, rows }];
    };

    const cell = (node: Node): readonly TableCell<RawBlock>[] => {
      if (!("tagName" in node) || (node.tagName !== "td" && node.tagName !== "th")) return [];
      const given = attributes(node, ["align", "valign", "colspan", "rowspan", "scope", "width", "nowrap"]);
      return [{
        header: node.tagName === "th",
        align: alignOf(given.get("align")),
        columns: span(given.get("colspan")),
        rows: span(given.get("rowspan")),
        ...parts(node),
      }];
    };

    return { flow, phrasing, nodes };
  };

  return {
    blocks: (pieces) => {
      const reading = read(pieces);
      if (reading) return reading.flow(reading.nodes);
      return pieces.flatMap((piece): readonly Block[] => {
        if (piece.kind === "html") return [asTyped(piece.html, piece.placeOf(0))];
        return piece.kind === "blocks" ? piece.read() : [];
      });
    },
    content: (pieces) => {
      // Any other tag would make the parser move or drop what is around it.
      const checked = pieces.map((piece): Piece => {
        if (piece.kind !== "html") return piece;
        const name = nameIn(piece.html);
        if (name === null || isInline(name)) return piece;
        const place = piece.placeOf(0);
        if (REFUSED.has(name)) report("unsafe-html", place, `\`<${name}>\` is not allowed.`);
        else if (isKnown(name)) report("stray-html", place, `\`<${name}>\` cannot be inside a paragraph.`, OWN_LINE);
        else report("unknown-element", place, `\`<${name}>\` is not an element of a document.`, AS_TEXT);
        return { kind: "content", read: () => [{ kind: "code", text: piece.html }] };
      });
      const reading = read(checked);
      if (reading) return reading.phrasing(reading.nodes);
      return checked.flatMap((piece): readonly Inline[] => {
        if (piece.kind === "html") return [{ kind: "code", text: piece.html }];
        return piece.kind === "content" ? piece.read() : [];
      });
    },
  };
}

const AS_TEXT = "If it is text, put it in backticks.";
const OWN_LINE = "Start it on a line of its own.";
const DEPTHS = { h1: 1, h2: 2, h3: 3, h4: 4, h5: 5, h6: 6 } as const;

const isInlineTag = (name: string): name is InlineTag => INLINE_TAGS.has(name);
const isContainerTag = (name: string): name is ContainerTag => CONTAINERS.has(name);

/** A paragraph that is one image is an image. */
export function paragraph(line: number, content: readonly Inline[]): Block {
  const [first, ...rest] = trim(content);
  return first?.kind === "image" && rest.length === 0
    ? { kind: "image", line, image: first }
    : { kind: "paragraph", line, content };
}

/** Without blank text and line breaks at either end. */
function trim(content: readonly Inline[]): readonly Inline[] {
  const isBlank = (inline: Inline): boolean =>
    inline.kind === "break" || (inline.kind === "text" && inline.text.trim() === "");
  const from = content.findIndex((inline) => !isBlank(inline));
  return from < 0 ? [] : content.slice(from, content.findLastIndex((inline) => !isBlank(inline)) + 1);
}

const aligned = (align: Align | null, line: number, blocks: readonly Block[]): readonly Block[] =>
  align === null || blocks.length === 0
    ? blocks
    : [{ kind: "container", line, tag: "div", align, content: [], blocks }];

function alignOf(value: string | undefined): Align | null {
  const align = value?.trim().toLowerCase();
  return align === "left" || align === "center" || align === "right" ? align : null;
}

const pixels = (value: string | undefined): number | null =>
  /^\s*[1-9]\d{0,4}(?:px)?\s*$/.test(value ?? "") ? Number.parseInt(value ?? "", 10) : null;

const span = (value: string | undefined): number => {
  const count = Number.parseInt(value ?? "1", 10);
  return count >= 1 && count <= 100 ? count : 1;
};

/** Every comment and tag. A quoted value may hold `>`. One without an end takes the rest. */
const TAGS = /<!--.*?(?:-->|$)|<(\/?)([a-z][^\s/>]*)(?:"[^"]*(?:"|$)|'[^']*(?:'|$)|[^>"'])*(?:>|$)/gis;

/** The offset after the tag that starts at `start`. */
function tagEnd(source: string, start: number): number {
  const tag = new RegExp(TAGS.source, "yis");
  tag.lastIndex = start;
  return start + (tag.exec(source)?.[0].length ?? 0);
}

interface Parsed {
  readonly nodes: readonly Node[];
  readonly source: string;
  readonly placeOf: (offset: number) => Place;
  /** The piece that an element stands for. */
  readonly standing: (element: Element) => Piece | undefined;
  readonly strays: readonly { readonly name: string; readonly offset: number; readonly end: boolean }[];
}

/** Null if the parser loses a piece, or the nesting is too deep to follow. */
function parse(pieces: readonly Piece[]): Parsed | null {
  const written = pieces.map((piece) => piece.kind === "html" ? piece.html : "").join("").toLowerCase();
  // No element of the author has this name.
  const taken = new Set(Array.from(written.matchAll(/piece-(\d+)-/g), ([, number]) => Number(number)));
  let free = 0;
  while (taken.has(free)) free += 1;
  const mark = `piece-${free}-`;

  const starts: number[] = [];
  const htmlPieces: Extract<Piece, { readonly kind: "html" }>[] = [];
  const between = pieces.some(({ kind }) => kind === "blocks") ? "\n" : "";
  let source = "";
  for (const [index, piece] of pieces.entries()) {
    if (piece.kind === "html") {
      starts.push(source.length);
      htmlPieces.push(piece);
      source += piece.html;
    } else source += `<${mark}${index}></${mark}${index}>`;
    // Blocks were on lines of their own.
    source += between;
  }
  const placeOf = (offset: number): Place => {
    const index = Math.max(0, lastUpTo(starts, offset));
    return htmlPieces[index]?.placeOf(offset - (starts[index] ?? 0)) ?? { line: 1, column: 1 };
  };
  const standing = ({ tagName }: Element): Piece | undefined =>
    tagName.startsWith(mark) ? pieces[Number(tagName.slice(mark.length))] : undefined;

  const { childNodes } = parseFragment(source, { sourceCodeLocationInfo: true, scriptingEnabled: false });
  const seen = new Set<Piece>();
  const ended = new Map<number, { readonly name: string; readonly hasEnd: boolean }>();
  const ends = new Set<number>();
  /** Parts whose own tags do not matter. */
  const closed: (readonly [number, number])[] = [];
  const queue = childNodes.map((node) => ({ node, depth: 1, inside: false }));
  for (let next = queue.pop(); next; next = queue.pop()) {
    const { node, depth, inside } = next;
    if (depth > DEEPEST) return null;
    if (!("tagName" in node)) continue;
    const { tagName, sourceCodeLocation: at } = node;
    const piece = standing(node);
    if (piece) {
      if (inside || seen.has(piece)) return null;
      seen.add(piece);
      ends.add(at?.endTag?.startOffset ?? -1);
      continue;
    }
    const isClosed = REFUSED.has(tagName) || tagName === "svg" || tagName === "pre";
    if (at) {
      if (at.endTag) ends.add(at.endTag.startOffset);
      if (isClosed) closed.push([at.startOffset, at.endOffset]);
      const mustEnd = !inside && !WITHOUT_END.has(tagName) && (isKnown(tagName) || isClosed) && tagName !== "embed";
      const selfClosed = tagName === "svg" && source.startsWith("/>", tagEnd(source, at.startOffset) - 2);
      if (mustEnd && !selfClosed) {
        // Browsers repeat an element that ends too late; the copies share its place.
        const hasEnd = Boolean(at.endTag) || ended.get(at.startOffset)?.hasEnd === true;
        ended.set(at.startOffset, { name: tagName, hasEnd });
      }
    }
    for (const child of node.childNodes) queue.push({ node: child, depth: depth + 1, inside: inside || isClosed });
  }
  if (seen.size !== pieces.filter(({ kind }) => kind !== "html").length) return null;

  closed.sort(([a], [b]) => a - b);
  let next = 0;
  let closedUntil = 0;
  const strayEnds = [...source.matchAll(TAGS)].flatMap((match) => {
    const { index: offset, 1: slash, 2: name = "" } = match;
    for (let part = closed[next]; part && part[0] <= offset; part = closed[next]) {
      closedUntil = Math.max(closedUntil, part[1]);
      next += 1;
    }
    // Browsers read these two as a whole element.
    const isWhole = /^(?:p|br)$/i.test(name);
    const isLost = slash === "/" && !isWhole && !ends.has(offset) && offset >= closedUntil;
    return isLost ? [{ name, offset, end: true }] : [];
  });
  const unended = [...ended].flatMap(([offset, { name, hasEnd }]) => hasEnd ? [] : [{ name, offset, end: false }]);
  return { nodes: childNodes, source, placeOf, standing, strays: [...strayEnds, ...unended] };
}
