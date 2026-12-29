import type { Json } from "../contract/component.domain.ts";
import type { Element } from "./tree.domain.ts";

// The typed document. The Markdown kinds are closed: a new look is a component,
// never another kind.

/** Elements that Markdown has no sign for and that mean the same everywhere. */
export type InlineTag =
  | "abbr" | "cite" | "dfn" | "ins" | "kbd" | "mark" | "rp" | "rt" | "ruby" | "samp" | "small" | "sub" | "sup"
  | "u" | "var";

export interface Image {
  readonly kind: "image";
  /** A percent-encoded relative address or the host-supplied image address. */
  readonly src: string;
  readonly missing?: boolean;
  readonly alt: string;
  readonly title?: string;
  /** Size in CSS pixels, as the author gave it. */
  readonly width?: number;
  readonly height?: number;
}

export interface Equation {
  readonly kind: "math";
  readonly tex: string;
  readonly display: boolean;
  readonly source: string;
  readonly line: number;
  readonly column: number;
}

/** A run of text, or a unit inside one. */
export type Inline =
  | { readonly kind: "raw"; readonly line?: number; readonly text: string }
  | { readonly kind: "value"; readonly source: string; readonly text: string }
  | Equation
  | Image
  | {
    readonly kind: "element";
    readonly tag: InlineTag;
    readonly title?: string;
    readonly children: readonly Inline[];
  }
  | { readonly kind: "text"; readonly text: string }
  | { readonly kind: "code"; readonly text: string }
  | { readonly kind: "break" }
  | { readonly kind: "strong" | "emphasis" | "strike"; readonly children: readonly Inline[] }
  | {
    readonly kind: "link";
    /** Checked and percent-encoded; relative addresses are for the host to resolve. */
    readonly href: string;
    readonly call?: { readonly id: string; readonly number: number };
    readonly title?: string;
    /** The text is the address itself, so nothing may change in it. */
    readonly bare: boolean;
    readonly children: readonly Inline[];
  };

export interface Listing {
  readonly kind: "listing";
  readonly line: number;
  readonly column: number;
  readonly text: string;
  readonly language: string;
  readonly meta: string;
  readonly spoken?: string;
}

/** A block, with the line of the source where it starts, from 1. */
export type Block<Extra = never> =
  | Extra
  | ComponentBlock
  | Listing
  | Equation
  | { readonly kind: "paragraph"; readonly line: number; readonly content: readonly Inline[] }
  | {
    readonly kind: "heading";
    /** Markdown heading text before whitespace and formulas are settled for narration. */
    readonly anchorText?: string;
    readonly line: number;
    readonly depth: 1 | 2 | 3 | 4 | 5 | 6;
    readonly content: readonly Inline[];
  }
  | {
    readonly kind: "list";
    readonly line: number;
    /** Number of the first item, or null for a list without numbers. */
    readonly start: number | null;
    readonly notes?: boolean;
    readonly items: readonly ListItem<Extra>[];
  }
  | { readonly kind: "quote"; readonly line: number; readonly blocks: readonly Block<Extra>[] }
  | { readonly kind: "rule"; readonly line: number }
  | {
    readonly kind: "table";
    readonly line: number;
    readonly head: readonly TableRow<Extra>[];
    readonly rows: readonly TableRow<Extra>[];
  }
  | { readonly kind: "image"; readonly line: number; readonly image: Image }
  | {
    readonly kind: "drawing";
    readonly line: number;
    /** What it shows, in words; null if the author did not say. */
    readonly label: string | null;
    /** One `<svg>`, made from an allowed list, so it is safe as it is. */
    readonly svg: Element;
  }
  | {
    readonly kind: "container";
    readonly line: number;
    readonly tag: ContainerTag;
    readonly align?: Align;
    /** Whether a `details` starts open. */
    readonly open?: boolean;
    /** Text at the start, such as the words of a `summary`; often empty. */
    readonly content: readonly Inline[];
    readonly blocks: readonly Block<Extra>[];
  };

/** Raw HTML that holds blocks. A `div` is only here for its alignment. */
export type ContainerTag = "details" | "div" | "dd" | "dl" | "dt" | "figcaption" | "figure" | "summary";

export type Align = "left" | "center" | "right";

export type TableRow<Extra = never> = readonly TableCell<Extra>[];

export interface TableCell<Extra = never> {
  /** Whether it names its row or column. */
  readonly header: boolean;
  readonly align: Align | null;
  readonly columns: number;
  readonly rows: number;
  readonly content: readonly Inline[];
  /** Only raw HTML can put blocks in a cell. */
  readonly blocks: readonly Block<Extra>[];
}

export type TaskState = "open" | "done";

export interface ListItem<Extra = never> {
  readonly line: number;
  readonly task: TaskState | null;
  readonly note?: { readonly id: string; readonly number: number; readonly calls: readonly string[] };
  /** The item's own text, in a list without blank lines; otherwise empty. */
  readonly content: readonly Inline[];
  readonly blocks: readonly Block<Extra>[];
}

export interface ComponentBlock {
  readonly kind: "component";
  readonly line: number;
  readonly name: string;
  readonly version: number;
  readonly props: Json;
  /** Literal input to show alongside the description on failure. */
  readonly fallbackSource?: string;
  readonly slots: Readonly<Record<string, readonly Block[]>>;
}

/** Before the catalog reads the page, raw blocks can also occur inside ordinary Markdown. */
export type SourceBlock = Block<RawBlock>;

export interface RawBlock {
  readonly kind: "raw";
  readonly line: number;
  readonly name: string;
  readonly head: string;
  readonly preset?: Readonly<Record<string, Json>>;
  readonly body: string | readonly SourceBlock[];
}
